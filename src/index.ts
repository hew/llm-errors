import { Request, Response, NextFunction } from 'express';
import { AsyncLocalStorage } from 'node:async_hooks';
import { V8ContextCapture, StackContextCapture } from './context-capture';
import { LLMErrorFormatter, LLMErrorContext } from './llm-formatter';

export interface LLMErrorOptions {
  enabled?: boolean;
  captureLocals?: boolean;
  outputFormat?: 'json' | 'console' | 'both';
  maxDepth?: number;
  includeSuggestions?: boolean;
  redactPatterns?: RegExp[];
}

class LLMErrorHandler {
  private formatter: LLMErrorFormatter;
  private v8Capture: V8ContextCapture;
  private stackCapture: StackContextCapture;
  private executionContext = new AsyncLocalStorage<Map<string, any>>();
  private options: LLMErrorOptions;
  
  constructor(options: LLMErrorOptions = {}) {
    this.options = {
      enabled: process.env.NODE_ENV !== 'production',
      captureLocals: true,
      outputFormat: 'json',
      maxDepth: 3,
      includeSuggestions: true,
      ...options
    };
    
    this.formatter = new LLMErrorFormatter();
    this.v8Capture = new V8ContextCapture();
    this.stackCapture = new StackContextCapture();
    
    if (this.options.enabled && this.options.captureLocals) {
      this.v8Capture.initialize().catch(console.error);
    }
  }
  
  wrap<T extends (...args: any[]) => any>(fn: T, name?: string): T {
    const handler = this;
    const functionName = name || fn.name || 'anonymous';
    
    return function wrappedFunction(this: any, ...args: any[]) {
      // Track the function call
      handler.formatter.trackCall(functionName, args);
      
      // Create or get execution context
      const context = handler.executionContext.getStore() || new Map();
      context.set(`${functionName}_input`, args);
      
      try {
        const result = fn.apply(this, args);
        
        // Handle async functions
        if (result instanceof Promise) {
          return result.catch((error: Error) => {
            return handler.handleError(error, {
              functionName,
              arguments: args,
              thisValue: this
            });
          });
        }
        
        return result;
      } catch (error) {
        throw handler.handleError(error as Error, {
          functionName,
          arguments: args,
          thisValue: this
        });
      }
    } as T;
  }
  
  private async handleError(error: Error, context: any): Promise<never> {
    if (!this.options.enabled) throw error;
    
    // Capture V8 context if available
    let v8Context = null;
    if (this.options.captureLocals) {
      v8Context = await this.v8Capture.captureContext(error);
    }
    
    // Capture stack context
    const stackContext = this.stackCapture.captureWithStack(error);
    
    // Format for LLM
    const llmContext = this.formatter.formatError(error, {
      ...context,
      v8Context,
      stackContext
    });
    
    // Redact sensitive data
    if (this.options.redactPatterns) {
      this.redactSensitiveData(llmContext);
    }
    
    // Output the formatted error
    this.outputError(llmContext, error);
    
    throw error;
  }
  
  private redactSensitiveData(context: LLMErrorContext) {
    const redact = (obj: any): any => {
      if (typeof obj === 'string') {
        let result = obj;
        for (const pattern of this.options.redactPatterns || []) {
          result = result.replace(pattern, '[REDACTED]');
        }
        return result;
      }
      if (typeof obj === 'object' && obj !== null) {
        for (const key in obj) {
          obj[key] = redact(obj[key]);
        }
      }
      return obj;
    };
    
    redact(context);
  }
  
  private outputError(context: LLMErrorContext, originalError: Error) {
    const output = {
      llm_context: context,
      original_error: {
        message: originalError.message,
        stack: originalError.stack
      },
      timestamp: new Date().toISOString(),
      session_id: Math.random().toString(36).substring(2, 15)
    };
    
    switch (this.options.outputFormat) {
      case 'console':
        console.error('LLM Error Context:', JSON.stringify(output, null, 2));
        break;
      case 'both':
        console.error('LLM Error Context:', JSON.stringify(output, null, 2));
        // Fall through
      case 'json':
      default:
        // In real implementation, would write to file or send to service
        process.stderr.write(JSON.stringify(output) + '\n');
        break;
    }
  }
  
  expressMiddleware() {
    const handler = this;
    
    return (err: Error, req: Request, res: Response, next: NextFunction) => {
      if (!this.options.enabled) {
        return next(err);
      }
      
      // Enhance error with request context
      const enhancedContext = {
        request: {
          method: req.method,
          path: req.path,
          query: req.query,
          body: req.body,
          headers: {
            'content-type': req.get('content-type'),
            'user-agent': req.get('user-agent')
          }
        }
      };
      
      this.handleError(err, enhancedContext).catch(() => {
        // Error is re-thrown by handleError
      });
      
      // Continue with normal error handling
      next(err);
    };
  }
}

// Export main functionality
export function createLLMErrorHandler(options?: LLMErrorOptions) {
  return new LLMErrorHandler(options);
}

export function llmWrap<T extends (...args: any[]) => any>(
  fn: T,
  name?: string,
  options?: LLMErrorOptions
): T {
  const handler = new LLMErrorHandler(options);
  return handler.wrap(fn, name);
}

export function llmErrorMiddleware(options?: LLMErrorOptions) {
  const handler = new LLMErrorHandler(options);
  return handler.expressMiddleware();
}

// Export types
export { LLMErrorContext } from './llm-formatter';