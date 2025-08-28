import { AsyncLocalStorage } from 'node:async_hooks';
import * as fs from 'node:fs';
import * as path from 'node:path';

export interface LLMErrorContext {
  summary: {
    error: string;
    errorType: string;
    likelyCause: string;
    fixComplexity: 'trivial' | 'simple' | 'complex';
  };
  
  execution: {
    callSequence: string[];
    dataFlow: Array<{
      step: number;
      description: string;
      variables: Record<string, any>;
    }>;
    asyncState: {
      pending: string[];
      resolved: string[];
      rejected: string[];
    };
  };
  
  code: {
    failingLine: string;
    failingExpression: string;
    surroundingLines: string[];
    interpretation: string;
    typeInfo: Record<string, string>;
  };
  
  diagnostics: {
    nullCheckNeeded: boolean;
    awaitMissing: boolean;
    typesMismatch: boolean;
    suggestedFixes: string[];
    relatedFiles: Array<{
      path: string;
      reason: string;
    }>;
  };
  
  data: {
    capturedVariables: Record<string, any>;
    functionArguments: any[];
    thisContext: any;
  };
}

export class LLMErrorFormatter {
  private executionContext = new AsyncLocalStorage<Map<string, any>>();
  private callStack: string[] = [];
  
  formatError(error: Error, context?: any): LLMErrorContext {
    const stackInfo = this.parseStack(error);
    const codeContext = this.extractCodeContext(stackInfo[0]);
    const interpretation = this.interpretError(error, codeContext);
    
    return {
      summary: {
        error: error.message,
        errorType: error.name,
        likelyCause: interpretation.cause,
        fixComplexity: interpretation.complexity
      },
      
      execution: {
        callSequence: this.callStack.slice(-10),
        dataFlow: this.extractDataFlow(),
        asyncState: {
          pending: [],
          resolved: [],
          rejected: []
        }
      },
      
      code: {
        failingLine: codeContext.failingLine,
        failingExpression: codeContext.expression,
        surroundingLines: codeContext.surroundingLines,
        interpretation: interpretation.description,
        typeInfo: {}
      },
      
      diagnostics: {
        nullCheckNeeded: interpretation.nullCheckNeeded,
        awaitMissing: interpretation.awaitMissing,
        typesMismatch: false,
        suggestedFixes: interpretation.fixes,
        relatedFiles: this.findRelatedFiles(stackInfo[0])
      },
      
      data: {
        capturedVariables: context?.variables || {},
        functionArguments: context?.arguments || [],
        thisContext: context?.thisValue
      }
    };
  }
  
  private parseStack(error: Error): Array<{file: string, line: number, column: number, function: string}> {
    const stack = error.stack || '';
    const frames: any[] = [];
    
    const lines = stack.split('\n').slice(1);
    for (const line of lines) {
      const match = line.match(/at\s+(.+?)\s+\((.+?):(\d+):(\d+)\)/);
      if (match) {
        frames.push({
          function: match[1],
          file: match[2],
          line: parseInt(match[3]),
          column: parseInt(match[4])
        });
      }
    }
    
    return frames;
  }
  
  private extractCodeContext(frame: any): any {
    if (!frame || !frame.file) {
      return {
        failingLine: '',
        expression: '',
        surroundingLines: []
      };
    }
    
    try {
      const code = fs.readFileSync(frame.file, 'utf-8');
      const lines = code.split('\n');
      const lineIndex = frame.line - 1;
      
      return {
        failingLine: lines[lineIndex] || '',
        expression: this.extractExpression(lines[lineIndex], frame.column),
        surroundingLines: lines.slice(
          Math.max(0, lineIndex - 2),
          Math.min(lines.length, lineIndex + 3)
        )
      };
    } catch {
      return {
        failingLine: '',
        expression: '',
        surroundingLines: []
      };
    }
  }
  
  private extractExpression(line: string, column: number): string {
    // Simple heuristic: extract the expression around the column
    const beforeDot = line.lastIndexOf('.', column);
    const afterSpace = line.indexOf(' ', column);
    
    if (beforeDot > -1) {
      const start = line.lastIndexOf(' ', beforeDot) + 1;
      const end = afterSpace > -1 ? afterSpace : line.length;
      return line.substring(start, end);
    }
    
    return line.trim();
  }
  
  private interpretError(error: Error, codeContext: any): any {
    const message = error.message.toLowerCase();
    const code = codeContext.failingLine.toLowerCase();
    
    // Pattern matching for common errors
    if (message.includes('cannot read') && message.includes('undefined')) {
      return {
        cause: 'Attempting to access property on undefined value',
        description: `The code is trying to access '${codeContext.expression}' but the object is undefined`,
        complexity: 'trivial' as const,
        nullCheckNeeded: true,
        awaitMissing: false,
        fixes: [
          `Add null check: if (obj && obj.property)`,
          `Use optional chaining: obj?.property`,
          `Ensure the value is initialized before access`
        ]
      };
    }
    
    if (message.includes('is not a function')) {
      const isPromise = code.includes('await') || code.includes('.then');
      return {
        cause: isPromise ? 'Missing await on async function' : 'Type mismatch - not a function',
        description: `Trying to call '${codeContext.expression}' as a function but it's not`,
        complexity: 'simple' as const,
        nullCheckNeeded: false,
        awaitMissing: isPromise,
        fixes: isPromise 
          ? [`Add 'await' before the function call`]
          : [`Check if the value is actually a function`, `Verify the import/require statement`]
      };
    }
    
    return {
      cause: 'Unknown error',
      description: error.message,
      complexity: 'complex' as const,
      nullCheckNeeded: false,
      awaitMissing: false,
      fixes: []
    };
  }
  
  private extractDataFlow(): any[] {
    const context = this.executionContext.getStore();
    if (!context) return [];
    
    const flow: any[] = [];
    let step = 1;
    
    context.forEach((value, key) => {
      flow.push({
        step: step++,
        description: key,
        variables: this.serializeForLLM(value)
      });
    });
    
    return flow;
  }
  
  private findRelatedFiles(frame: any): Array<{path: string, reason: string}> {
    if (!frame || !frame.file) return [];
    
    const related: Array<{path: string, reason: string}> = [];
    const dir = path.dirname(frame.file);
    
    try {
      // Look for test files
      const baseName = path.basename(frame.file, path.extname(frame.file));
      const testFile = path.join(dir, `${baseName}.test.ts`);
      if (fs.existsSync(testFile)) {
        related.push({
          path: testFile,
          reason: 'Test file for this module'
        });
      }
      
      // Look for type definitions
      const typeFile = path.join(dir, `${baseName}.d.ts`);
      if (fs.existsSync(typeFile)) {
        related.push({
          path: typeFile,
          reason: 'Type definitions'
        });
      }
    } catch {
      // Ignore
    }
    
    return related;
  }
  
  serializeForLLM(obj: any, depth = 0, seen = new WeakSet()): any {
    if (depth > 3) return '[depth limit exceeded]';
    if (obj === null) return { type: 'null', hint: 'This might be the issue' };
    if (obj === undefined) return { type: 'undefined', hint: 'This might be the issue' };
    
    const type = typeof obj;
    
    if (type === 'function') {
      return {
        type: 'function',
        name: obj.name || 'anonymous',
        async: obj.constructor.name === 'AsyncFunction',
        signature: obj.toString().split('{')[0].trim()
      };
    }
    
    if (type === 'object') {
      if (seen.has(obj)) return '[circular reference]';
      seen.add(obj);
      
      if (obj instanceof Promise) {
        return {
          type: 'Promise',
          status: 'pending',
          hint: 'Missing await?'
        };
      }
      
      if (Array.isArray(obj)) {
        return {
          type: 'Array',
          length: obj.length,
          sample: obj.slice(0, 3).map(v => this.serializeForLLM(v, depth + 1, seen)),
          hasUndefined: obj.includes(undefined),
          hasNull: obj.includes(null)
        };
      }
      
      if (obj instanceof Error) {
        return {
          type: 'Error',
          name: obj.name,
          message: obj.message,
          stack: obj.stack?.split('\n').slice(0, 3)
        };
      }
      
      // Regular object
      const keys = Object.keys(obj);
      return {
        type: 'Object',
        className: obj.constructor?.name,
        keys: keys.slice(0, 10),
        sample: Object.fromEntries(
          keys.slice(0, 5).map(k => [k, this.serializeForLLM(obj[k], depth + 1, seen)])
        )
      };
    }
    
    // Primitives
    if (type === 'string' && obj.length > 100) {
      return obj.substring(0, 100) + '...[truncated]';
    }
    
    return obj;
  }
  
  trackCall(functionName: string, args: any[]) {
    this.callStack.push(`${functionName}(${args.map(a => this.briefType(a)).join(', ')})`);
    if (this.callStack.length > 100) {
      this.callStack.shift();
    }
  }
  
  private briefType(value: any): string {
    if (value === null) return 'null';
    if (value === undefined) return 'undefined';
    const type = typeof value;
    if (type === 'object') {
      if (Array.isArray(value)) return `Array[${value.length}]`;
      return value.constructor?.name || 'Object';
    }
    if (type === 'string') return `"${value.substring(0, 10)}${value.length > 10 ? '...' : ''}"`;
    return String(value);
  }
}