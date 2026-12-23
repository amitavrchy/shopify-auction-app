// The small part of `pg` used for LISTEN; Prisma cannot listen for notifications.
declare module "pg" {
  export class Client {
    constructor(config: { connectionString?: string; keepAlive?: boolean });
    connect(): Promise<void>;
    end(): Promise<void>;
    query(sql: string): Promise<unknown>;
    on(event: "notification", listener: (message: { payload?: string }) => void): this;
    on(event: "error", listener: (error: Error) => void): this;
    on(event: "end", listener: () => void): this;
  }
  const pg: { Client: typeof Client };
  export default pg;
}
