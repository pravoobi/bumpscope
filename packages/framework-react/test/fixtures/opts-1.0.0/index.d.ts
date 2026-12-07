export interface Defaults { queries?: { cacheTime?: number; retry?: number } }
export declare class Client { constructor(config?: { defaults?: Defaults }); }
export declare function useThing(key: string, options?: { cacheTime?: number; keepData?: boolean; mode?: string }): { data: string };
export declare function useThing(options: { cacheTime?: number; keepData?: boolean; mode?: string }): { data: string };
export declare function other(options?: { a?: number }): void;
export declare function build(options?: { a?: number; b?: number }): void;
