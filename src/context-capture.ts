import inspector from 'node:inspector';
import { promisify } from 'node:util';
import { AsyncLocalStorage } from 'node:async_hooks';

interface CapturedVariable {
  name: string;
  type: string;
  value: any;
  className?: string;
}

interface CapturedFrame {
  functionName: string;
  fileName: string;
  lineNumber: number;
  columnNumber: number;
  localVariables: CapturedVariable[];
  thisValue?: any;
}

export class V8ContextCapture {
  private session: inspector.Session | null = null;
  private isEnabled: boolean = false;
  
  constructor() {
    // Only enable in development by default
    this.isEnabled = process.env.NODE_ENV !== 'production';
  }

  async initialize() {
    if (!this.isEnabled) return;
    
    this.session = new inspector.Session();
    this.session.connect();
    
    // Enable debugger
    await this.post('Debugger.enable', {});
    await this.post('Runtime.enable', {});
  }

  private post(method: string, params: any = {}): Promise<any> {
    if (!this.session) throw new Error('Session not initialized');
    
    return new Promise((resolve, reject) => {
      this.session!.post(method, params, (err, result) => {
        if (err) reject(err);
        else resolve(result);
      });
    });
  }

  async captureContext(error: Error): Promise<CapturedFrame[]> {
    if (!this.isEnabled || !this.session) return [];
    
    const frames: CapturedFrame[] = [];
    
    try {
      // Parse stack trace to get locations
      const stackLines = error.stack?.split('\n') || [];
      
      for (let i = 1; i < Math.min(4, stackLines.length); i++) {
        const line = stackLines[i];
        const match = line.match(/at\s+(.+?)\s+\((.+?):(\d+):(\d+)\)/);
        
        if (match) {
          const [, functionName, fileName, lineNumber, columnNumber] = match;
          
          // Set breakpoint at this location
          const { breakpointId } = await this.post('Debugger.setBreakpoint', {
            location: {
              scriptId: await this.getScriptId(fileName),
              lineNumber: parseInt(lineNumber) - 1,
              columnNumber: parseInt(columnNumber) - 1
            }
          });

          // Get the call frame at this location
          const frame = await this.captureFrameAtLocation(
            functionName,
            fileName,
            parseInt(lineNumber),
            parseInt(columnNumber)
          );
          
          if (frame) {
            frames.push(frame);
          }

          // Clean up breakpoint
          await this.post('Debugger.removeBreakpoint', { breakpointId });
        }
      }
    } catch (err) {
      console.error('Failed to capture V8 context:', err);
    }
    
    return frames;
  }

  private async getScriptId(fileName: string): Promise<string> {
    // Get all scripts and find matching one
    const { result } = await this.post('Runtime.evaluate', {
      expression: `Array.from(__inspector.scripts()).find(s => s.url.includes('${fileName}'))?.id`
    });
    
    return result.value || '0';
  }

  private async captureFrameAtLocation(
    functionName: string,
    fileName: string,
    lineNumber: number,
    columnNumber: number
  ): Promise<CapturedFrame | null> {
    try {
      // Use Runtime.evaluate to capture local scope
      const { result } = await this.post('Runtime.evaluate', {
        expression: `
          (() => {
            try {
              const e = new Error();
              const stack = e.stack.split('\\n');
              // Return current scope
              return {
                locals: typeof arguments !== 'undefined' ? Array.from(arguments) : [],
                thisValue: this
              };
            } catch (e) {
              return null;
            }
          })()
        `,
        returnByValue: true
      });

      const localVariables = await this.extractLocalVariables();
      
      return {
        functionName,
        fileName,
        lineNumber,
        columnNumber,
        localVariables,
        thisValue: result?.value?.thisValue
      };
    } catch (err) {
      return null;
    }
  }

  private async extractLocalVariables(): Promise<CapturedVariable[]> {
    // This would need more sophisticated implementation
    // For now, return empty array as placeholder
    return [];
  }

  async cleanup() {
    if (this.session) {
      await this.post('Debugger.disable', {});
      await this.post('Runtime.disable', {});
      this.session.disconnect();
      this.session = null;
    }
  }
}

// Alternative approach using Error.captureStackTrace and prepareStackTrace
export class StackContextCapture {
  private originalPrepareStackTrace: any;
  
  constructor() {
    this.originalPrepareStackTrace = Error.prepareStackTrace;
  }

  captureWithStack(error: Error): any {
    const capturedContext: any = {};
    
    // Override prepareStackTrace to capture CallSite objects
    Error.prepareStackTrace = (err, stack) => {
      capturedContext.frames = stack.map(frame => ({
        functionName: frame.getFunctionName() || '<anonymous>',
        fileName: frame.getFileName(),
        lineNumber: frame.getLineNumber(),
        columnNumber: frame.getColumnNumber(),
        isConstructor: frame.isConstructor(),
        isNative: frame.isNative(),
        typeName: frame.getTypeName(),
        methodName: frame.getMethodName(),
        // These would need V8 internal access to get actual values
        thisValue: frame.getThis ? this.serializeValue(frame.getThis()) : undefined,
        arguments: frame.getFunction ? this.extractArguments(frame.getFunction()) : []
      }));
      
      return stack;
    };

    // Trigger stack trace capture
    const stack = error.stack;
    
    // Restore original
    Error.prepareStackTrace = this.originalPrepareStackTrace;
    
    return capturedContext;
  }

  private serializeValue(value: any): any {
    if (value === null || value === undefined) return value;
    if (typeof value === 'function') return `[Function: ${value.name || 'anonymous'}]`;
    if (typeof value === 'object') {
      try {
        return JSON.parse(JSON.stringify(value));
      } catch {
        return '[Circular or Complex Object]';
      }
    }
    return value;
  }

  private extractArguments(fn: Function): any[] {
    // This would need V8 internals
    return [];
  }
}