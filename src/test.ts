import { llmWrap } from './index';

console.log('🧪 LLM Error Formatter Test\n');
console.log('=' .repeat(50));

// Test 1: Simple null reference error
async function testNullReference() {
  console.log('\nTest 1: Null Reference Error');
  console.log('-'.repeat(30));
  
  interface User {
    name: string;
    profile: {
      age: number;
    };
  }
  
  const processUser = llmWrap(function processUser(user: User | null) {
    // This will fail if user is null
    return user.name.toUpperCase();
  }, 'processUser', { outputFormat: 'console' });
  
  try {
    const result = processUser(null as any);
  } catch (error) {
    // Error will be formatted and logged
  }
}

// Test 2: Promise without await
async function testMissingAwait() {
  console.log('\nTest 2: Missing Await Error');
  console.log('-'.repeat(30));
  
  const fetchData = llmWrap(async function fetchData() {
    return { data: 'test' };
  }, 'fetchData', { outputFormat: 'console' });
  
  const processData = llmWrap(function processData(data: any) {
    // Bug: forgot to await fetchData
    const result = fetchData();
    // This will fail - result is a Promise, not an object
    return result.data.toUpperCase();
  }, 'processData', { outputFormat: 'console' });
  
  try {
    processData({});
  } catch (error) {
    // Error will be formatted and logged
  }
}

// Test 3: Array with null values
async function testArrayWithNulls() {
  console.log('\nTest 3: Array With Nulls Error');
  console.log('-'.repeat(30));
  
  const processItems = llmWrap(function processItems(items: any[]) {
    return items.map(item => item.value * 2);
  }, 'processItems', { outputFormat: 'console' });
  
  try {
    const items = [
      { value: 10 },
      null,
      { value: 20 },
      undefined,
      { value: 30 }
    ];
    processItems(items);
  } catch (error) {
    // Error will be formatted and logged
  }
}

// Run all tests
async function runTests() {
  await testNullReference();
  await testMissingAwait();
  await testArrayWithNulls();
  
  console.log('\n' + '='.repeat(50));
  console.log('✅ Tests complete - check output above for LLM-formatted errors');
}

runTests().catch(console.error);