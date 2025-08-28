import express from 'express';
import { llmWrap, llmErrorMiddleware, createLLMErrorHandler } from './index';

// Demo: Complex async function with potential null errors
interface User {
  id: string;
  name: string;
  email: string;
  profile?: {
    avatar?: string;
    bio?: string;
  };
}

class UserService {
  private users: Map<string, User> = new Map();
  
  constructor() {
    // Add some test data
    this.users.set('user1', {
      id: 'user1',
      name: 'Alice',
      email: 'alice@example.com',
      profile: { bio: 'Developer' }
    });
    
    this.users.set('user2', {
      id: 'user2',
      name: 'Bob',
      email: 'bob@example.com'
    });
  }
  
  async getUser(id: string): Promise<User | null> {
    // Simulate async operation
    await new Promise(resolve => setTimeout(resolve, 10));
    return this.users.get(id) || null;
  }
  
  async getUsers(ids: string[]): Promise<User[]> {
    const users = await Promise.all(
      ids.map(id => this.getUser(id))
    );
    
    // BUG: Not filtering out nulls!
    return users as User[];
  }
  
  formatUserDisplay(user: User): string {
    // BUG: Not checking if user is null
    return `${user.name.toUpperCase()} (${user.email})`;
  }
  
  async getUserAvatars(ids: string[]): Promise<string[]> {
    const users = await this.getUsers(ids);
    
    // BUG: Not checking if profile exists
    return users.map(user => user.profile.avatar || 'default.png');
  }
}

// Create Express app with LLM error handling
function createDemoApp() {
  const app = express();
  app.use(express.json());
  
  const userService = new UserService();
  const handler = createLLMErrorHandler({
    enabled: true,
    captureLocals: true,
    outputFormat: 'both',
    includeSuggestions: true
  });
  
  // Wrap service methods
  const wrappedGetUsers = handler.wrap(
    userService.getUsers.bind(userService),
    'UserService.getUsers'
  );
  
  const wrappedFormatDisplay = handler.wrap(
    userService.formatUserDisplay.bind(userService),
    'UserService.formatUserDisplay'
  );
  
  const wrappedGetAvatars = handler.wrap(
    userService.getUserAvatars.bind(userService),
    'UserService.getUserAvatars'
  );
  
  // Routes that will trigger errors
  app.get('/users/:id/display', async (req, res, next) => {
    try {
      const user = await userService.getUser(req.params.id);
      // This will fail if user is null
      const display = wrappedFormatDisplay(user as any);
      res.json({ display });
    } catch (error) {
      next(error);
    }
  });
  
  app.get('/users/avatars', async (req, res, next) => {
    try {
      const ids = (req.query.ids as string)?.split(',') || [];
      // This will fail when hitting users without profiles
      const avatars = await wrappedGetAvatars(ids);
      res.json({ avatars });
    } catch (error) {
      next(error);
    }
  });
  
  app.post('/users/bulk', async (req, res, next) => {
    try {
      const { ids } = req.body;
      const users = await wrappedGetUsers(ids);
      
      // This will fail when we try to format null users
      const formatted = users.map(user => wrappedFormatDisplay(user));
      res.json({ users: formatted });
    } catch (error) {
      next(error);
    }
  });
  
  // Apply LLM error middleware
  app.use(llmErrorMiddleware({
    enabled: true,
    outputFormat: 'both'
  }));
  
  // Fallback error handler
  app.use((err: any, req: express.Request, res: express.Response, next: express.NextFunction) => {
    res.status(500).json({
      error: err.message,
      llm_hint: 'Check console for LLM-formatted error context'
    });
  });
  
  return app;
}

// Demo runner
async function runDemo() {
  console.log('🚀 Starting LLM Error Demo Server...\n');
  
  const app = createDemoApp();
  const server = app.listen(3000, () => {
    console.log('Server running on http://localhost:3000\n');
    console.log('Try these URLs to trigger different errors:');
    console.log('1. GET http://localhost:3000/users/user3/display');
    console.log('   -> Null user error\n');
    console.log('2. GET http://localhost:3000/users/avatars?ids=user1,user2,user3');
    console.log('   -> Missing profile property error\n');
    console.log('3. POST http://localhost:3000/users/bulk');
    console.log('   Body: {"ids": ["user1", "user3", "user2"]}');
    console.log('   -> Multiple cascading errors\n');
  });
  
  // Programmatically trigger some errors for demo
  setTimeout(async () => {
    console.log('\n📝 Triggering demo errors...\n');
    
    try {
      const service = new UserService();
      const wrapped = llmWrap(service.formatUserDisplay.bind(service), 'formatUserDisplay', {
        outputFormat: 'console'
      });
      
      const user = await service.getUser('nonexistent');
      wrapped(user as any);
    } catch (error) {
      console.log('\n✅ Error successfully caught and formatted for LLM!\n');
    }
    
    // Keep server running
  }, 2000);
}

// Run if called directly
if (require.main === module) {
  runDemo().catch(console.error);
}

export { createDemoApp, UserService };