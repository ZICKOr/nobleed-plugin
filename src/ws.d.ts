declare module 'ws' {
  export interface WebSocket {
    readyState: number;
    send(data: string | Buffer): void;
    close(): void;
    on(event: string, listener: (...args: any[]) => void): this;
  }
  export class WebSocketServer {
    constructor(options?: Record<string, any>);
    clients: Set<WebSocket>;
    on(event: string, listener: (...args: any[]) => void): this;
    emit(event: string, ...args: any[]): boolean;
    handleUpgrade(req: any, socket: any, head: any, cb: (ws: WebSocket) => void): void;
    close(cb?: () => void): void;
  }
}
