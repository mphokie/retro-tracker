import { randomUUID } from 'node:crypto';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, QueryCommand, PutCommand, UpdateCommand, DeleteCommand, type QueryCommandOutput } from '@aws-sdk/lib-dynamodb';
import type { APIGatewayProxyEventV2WithJWTAuthorizer, Context } from 'aws-lambda';
import { Logger } from '@aws-lambda-powertools/logger';
import { validateItem } from '../src/model';

const db = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const logger = new Logger({ serviceName: 'retro-inventory-items', persistentLogAttributes: { environment: process.env.ENVIRONMENT } });
export function createHandler(client: Pick<typeof db, 'send'>, tableName: string, baseLogger = logger) {
  return async (event: APIGatewayProxyEventV2WithJWTAuthorizer, context?: Context) => {
    const started = Date.now();
    const log = baseLogger.createChild({ persistentLogAttributes: {
      api_request_id: event.requestContext.requestId, method: event.requestContext.http.method,
      route: event.routeKey, table_name: tableName,
    } });
    if (context) log.addContext(context);
    const remainingTime = () => context?.getRemainingTimeInMillis();
    let pagesLoaded = 0;
    let itemsLoaded = 0;
    const reply = (statusCode: number, body: unknown) => {
      const serialized = JSON.stringify(body);
      const details = { status_code: statusCode, duration_ms: Date.now() - started, response_bytes: Buffer.byteLength(serialized), pages_loaded: pagesLoaded, items_loaded: itemsLoaded, remaining_time_ms: remainingTime() };
      if (statusCode >= 400) log.warn('Item request completed with an error response', details);
      else log.info('Item request completed', details);
      if (details.response_bytes > 5 * 1024 * 1024) log.warn('Item response approaching Lambda synchronous payload limit', details);
      return { statusCode, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' }, body: serialized };
    };
    log.info('Item request started', { remaining_time_ms: remainingTime() });
    const owner = event.requestContext.authorizer?.jwt?.claims?.sub;
    if (typeof owner !== 'string' || !owner) return reply(401, { message: 'Sign in to continue.' });
    const method = event.requestContext.http.method;
    const id = event.pathParameters?.id;
    if (id && !/^[0-9a-f-]{36}$/.test(id)) return reply(400, { message: 'Invalid item ID.' });
    try {
      if (method === 'GET' && !id) {
        const items: Record<string, unknown>[] = [];
        const after = event.queryStringParameters?.cursor;
        if (after && !/^[0-9a-f-]{36}$/.test(after)) return reply(400, { message: 'Invalid collection cursor.' });
        let cursor: QueryCommandOutput['LastEvaluatedKey'] = after ? { owner, id: after } : undefined;
        {
          const pageStarted = Date.now();
          log.info('DynamoDB item query started', { page_number: pagesLoaded + 1, has_cursor: !!cursor, items_loaded: itemsLoaded, remaining_time_ms: remainingTime() });
          const page = await client.send(new QueryCommand({
            TableName: tableName,
            KeyConditionExpression: '#owner = :owner',
            ExpressionAttributeNames: { '#owner': 'owner' },
            ExpressionAttributeValues: { ':owner': owner },
            ExclusiveStartKey: cursor, Limit: 20,
          }));
          for (const row of page.Items ?? []) { const { owner: _owner, ...item } = row; items.push(item); }
          cursor = page.LastEvaluatedKey;
          pagesLoaded++;
          itemsLoaded = items.length;
          log.info('DynamoDB item query completed', {
            page_number: pagesLoaded, items_returned: page.Items?.length ?? 0,
            count: page.Count, scanned_count: page.ScannedCount, items_loaded: itemsLoaded,
            has_more_pages: !!cursor, duration_ms: Date.now() - pageStarted,
            dynamodb_request_id: page.$metadata?.requestId, attempts: page.$metadata?.attempts,
            retry_delay_ms: page.$metadata?.totalRetryDelay, remaining_time_ms: remainingTime(),
          });
        }
        return reply(200, { items, nextCursor: cursor?.id ?? null });
      }
      if (method === 'DELETE' && id) {
        await client.send(new DeleteCommand({ TableName: tableName, Key: { owner, id }, ConditionExpression: 'attribute_exists(id)' }));
        return reply(200, { id });
      }
      if ((method === 'POST' && !id) || (method === 'PUT' && id)) {
        let input;
        try {
          const body = event.isBase64Encoded ? Buffer.from(event.body ?? '', 'base64').toString('utf8') : event.body ?? '';
          input = validateItem(JSON.parse(body));
        } catch (error) { return reply(400, { message: error instanceof SyntaxError ? 'Invalid JSON.' : (error as Error).message }); }
        const updatedAt = new Date().toISOString();
        if (method === 'POST') {
          const item = { ...input, id: randomUUID(), createdAt: updatedAt, updatedAt };
          await client.send(new PutCommand({ TableName: tableName, Item: { ...item, owner }, ConditionExpression: 'attribute_not_exists(id)' }));
          return reply(201, item);
        }
        const values = { ...input, updatedAt };
        const keys = Object.keys(values) as (keyof typeof values)[];
        const result = await client.send(new UpdateCommand({
          TableName: tableName, Key: { owner, id }, ConditionExpression: 'attribute_exists(id)',
          UpdateExpression: 'SET ' + keys.map((_, i) => `#f${i} = :v${i}`).join(', '),
          ExpressionAttributeNames: Object.fromEntries(keys.map((key, i) => [`#f${i}`, key])),
          ExpressionAttributeValues: Object.fromEntries(keys.map((key, i) => [`:v${i}`, values[key]])), ReturnValues: 'ALL_NEW',
        }));
        const { owner: _owner, ...item } = result.Attributes!;
        return reply(200, item);
      }
      return reply(405, { message: 'Method not allowed.' });
    } catch (error) {

      const metadata = (error as { $metadata?: { requestId?: string; httpStatusCode?: number; attempts?: number; totalRetryDelay?: number } })?.$metadata;
      const details = { error, pages_loaded: pagesLoaded, items_loaded: itemsLoaded,
        duration_ms: Date.now() - started, remaining_time_ms: remainingTime(),
        dynamodb_request_id: metadata?.requestId, dynamodb_status_code: metadata?.httpStatusCode,
        attempts: metadata?.attempts, retry_delay_ms: metadata?.totalRetryDelay };
      if ((error as Error)?.name === 'ConditionalCheckFailedException') {
        log.warn('Item not found for mutation', details);
        return reply(404, { message: 'Item not found. Refresh your collection.' });
      }
      log.error('Item request failed', details);
      return reply(500, { message: 'Unable to save or load your collection. Please try again.' });
    }
  };
}
export const handler = createHandler(db, process.env.TABLE_NAME!);
