import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHandler } from '../backend/handler';
import { emptyItem } from '../src/model';
import type { APIGatewayProxyEventV2WithJWTAuthorizer } from 'aws-lambda';
import { Logger } from '@aws-lambda-powertools/logger';

function event(method: string, body?: unknown, id?: string, owner: string | undefined = 'user-a') {
  return { requestContext: { http: { method }, authorizer: { jwt: { claims: { sub: owner } } } }, pathParameters: id ? { id } : undefined, body: body === undefined ? undefined : JSON.stringify(body) } as unknown as APIGatewayProxyEventV2WithJWTAuthorizer;
}
function fixture(responses: unknown[] = [{}]) {
  const calls: any[] = [];
  const client = { send: async (command: any) => { calls.push(command.input); const response = responses.shift(); if (response instanceof Error) throw response; return response; } };
  return { calls, handler: createHandler(client as any, 'items', new Logger({ logLevel: 'SILENT' })) };
}
test('rejects anonymous requests without reading the database', async () => {
  const { handler, calls } = fixture(); const request = event('GET'); delete request.requestContext.authorizer.jwt.claims.sub;
  assert.equal((await handler(request)).statusCode, 401); assert.equal(calls.length, 0);
});
test('returns bounded pages and resumes only within the authenticated partition', async () => {
  const id = '12345678-1234-1234-1234-123456789abc';
  const { handler, calls } = fixture([{ Items: [{ owner: 'user-a', id }], LastEvaluatedKey: { owner: 'user-a', id } }, { Items: [{ owner: 'user-a', id: 'two' }] }]);
  const response = await handler(event('GET'));
  assert.deepEqual(JSON.parse(response.body), { items: [{ id }], nextCursor: id });
  assert.equal(calls.length, 1); assert.equal(calls[0].Limit, 20);
  const next = event('GET'); next.queryStringParameters = { cursor: id };
  assert.deepEqual(JSON.parse((await handler(next)).body), { items: [{ id: 'two' }], nextCursor: null });
  assert.deepEqual(calls[1].ExclusiveStartKey, { owner: 'user-a', id });
  // DynamoDB rejects the literal reserved keyword "owner" in expressions.
  for (const query of calls) {
    assert.equal(query.KeyConditionExpression, '#owner = :owner');
    assert.deepEqual(query.ExpressionAttributeNames, { '#owner': 'owner' });
    assert.deepEqual(query.ExpressionAttributeValues, { ':owner': 'user-a' });
  }
  const invalid = event('GET'); invalid.queryStringParameters = { cursor: '{"owner":"user-b"}' };
  assert.equal((await handler(invalid)).statusCode, 400); assert.equal(calls.length, 2);
});
test('creation takes ownership from JWT, strips unknown fields, and trims input', async () => {
  const { handler, calls } = fixture();
  const response = await handler(event('POST', { ...emptyItem, platform: 'NES', title: ' Zelda ', maker: 'Nintendo', owner: 'user-b', id: 'attacker' }));
  assert.equal(response.statusCode, 201); assert.equal(calls[0].Item.owner, 'user-a'); assert.equal(calls[0].Item.title, 'Zelda'); assert.notEqual(calls[0].Item.id, 'attacker');
});
test('malformed and invalid items do not reach DynamoDB', async () => {
  const { handler, calls } = fixture();
  for (const body of [{}, { ...emptyItem, platform: 'NES', title: 'Item', maker: 'Artist', year: 'abc' }, { ...emptyItem, platform: 'NES', title: 'Item', maker: 'Artist', notes: 'x'.repeat(4001) }]) assert.equal((await handler(event('POST', body))).statusCode, 400);
  const malformed = event('POST'); malformed.body = '{'; assert.equal((await handler(malformed)).statusCode, 400); assert.equal(calls.length, 0);
});
test('updates cannot create missing items or access another owner', async () => {
  const failure = new Error('missing'); failure.name = 'ConditionalCheckFailedException';
  const { handler, calls } = fixture([failure]); const id = '12345678-1234-1234-1234-123456789abc';
  const result = await handler(event('PUT', { ...emptyItem, platform: 'NES', title: 'Zelda', maker: 'Nintendo' }, id));
  assert.equal(result.statusCode, 404); assert.deepEqual(calls[0].Key, { owner: 'user-a', id }); assert.equal(calls[0].ConditionExpression, 'attribute_exists(id)');
});
test('deletion is scoped to the signed-in user', async () => {
  const { handler, calls } = fixture(); const id = '12345678-1234-1234-1234-123456789abc';
  assert.equal((await handler(event('DELETE', undefined, id))).statusCode, 200);
  assert.deepEqual(calls[0].Key, { owner: 'user-a', id });
});

test('logs page progress and subsequent request failure without item contents or tokens', async () => {
  const entries: { level: string; message: string; details: any }[] = [];
  const log = new Logger();
  const child = new Logger();
  log.createChild = () => child;
  for (const level of ['info', 'warn', 'error'] as const) {
    child[level] = ((message: string, details: unknown) => { entries.push({ level, message, details }); }) as typeof child[typeof level];
  }
  const failure = Object.assign(new Error('DynamoDB throttled'), { name: 'ThrottlingException', $metadata: { requestId: 'ddb-request', attempts: 3, totalRetryDelay: 250, httpStatusCode: 400 } });
  let page = 0;
  const client = { send: async () => {
    if (page++ === 0) return { Items: [{ owner: 'user-a', id: 'one', notes: 'private notes' }], LastEvaluatedKey: { owner: 'user-a', id: 'one' } };
    throw failure;
  } };
  const request = event('GET'); request.headers = { authorization: 'Bearer secret-token' };
  const handle = createHandler(client as any, 'items', log);
  assert.equal((await handle(request)).statusCode, 200);
  const result = await handle(request);
  assert.equal(result.statusCode, 500);
  const completed = entries.find(e => e.message === 'DynamoDB item query completed')!;
  assert.equal(completed.details.items_loaded, 1);
  assert.equal(completed.details.has_more_pages, true);
  const failed = entries.find(e => e.level === 'error')!;
  assert.equal(failed.details.pages_loaded, 0);
  assert.equal(failed.details.items_loaded, 0);
  assert.equal(failed.details.error, failure);
  assert.equal(failed.details.dynamodb_request_id, 'ddb-request');
  assert.equal(failed.details.attempts, 3);
  assert.doesNotMatch(JSON.stringify(entries), /private notes|secret-token|user-a/);
});

test('persists cover data on creation and supports explicit cover removal on update', async () => {
  const id = '12345678-1234-1234-1234-123456789abc';
  const coverData = 'data:image/jpeg;base64,/9j/2Q==';
  const { handler, calls } = fixture([{}, { Attributes: { owner: 'user-a', id, coverData: '' } }]);
  const body = { ...emptyItem, platform: 'NES', title: 'Zelda', maker: 'Nintendo', coverData };
  assert.equal((await handler(event('POST', body))).statusCode, 201);
  assert.equal(calls[0].Item.coverData, coverData);
  assert.equal((await handler(event('PUT', { ...body, coverData: '' }, id))).statusCode, 200);
  const field = Object.entries(calls[1].ExpressionAttributeNames).find(([, value]) => value === 'coverData')![0];
  assert.equal(calls[1].ExpressionAttributeValues[field.replace('#f', ':v')], '');
});
