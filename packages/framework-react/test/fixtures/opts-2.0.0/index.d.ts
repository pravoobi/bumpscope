export interface Defaults { queries?: { retry?: number } }
export declare class Client { constructor(config?: { defaults?: Defaults }); }
export declare function useThing(options: { key: string; mode?: "a" | "b" }): { data: string };
export declare function other(options?: { a?: number }): void;
export declare function build(options: { a: number; b?: number }): void;
