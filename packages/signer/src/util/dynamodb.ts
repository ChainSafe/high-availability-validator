import {DynamoDBClient} from "@aws-sdk/client-dynamodb";

// Shared by the `dynamodb` backends (03, 03c). One regional table; no multi-writer global tables.
// The application builds the `DynamoDBClient` and creates the table with `DYNAMODB_TABLE_SCHEMA`.

/** Table key schema, for the application's `CreateTable`. Both stores can share one table. */
export const DYNAMODB_TABLE_SCHEMA = {
  KeySchema: [
    {AttributeName: "pk", KeyType: "HASH"},
    {AttributeName: "sk", KeyType: "RANGE"},
  ],
  AttributeDefinitions: [
    {AttributeName: "pk", AttributeType: "S"},
    {AttributeName: "sk", AttributeType: "S"},
  ],
} as const;

/** Item attribute name of the value bytes */
export const ATTR_VALUE = "d";
/** DynamoDB's max item size is 400 KB, attribute names and key values included. Leave room for those. */
const MAX_VALUE_BYTES = 390 * 1024;

export interface DynamoDbStoreOptions {
  client: DynamoDBClient;
  tableName: string;
}

export function assertItemSize(value: Uint8Array): void {
  if (value.length > MAX_VALUE_BYTES) {
    throw new Error(`Value of ${value.length} bytes exceeds the DynamoDB item size limit`);
  }
}
