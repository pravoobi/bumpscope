interface Comp<P> { new (...args: any[]): { $props: P } }
export declare const UiButton: Comp<{ size?: "small" | "large"; text?: string; disabled?: boolean; key?: string; class?: string }>;
export declare const UiCard: Comp<{ title: string; outlined?: boolean; elevation: number }>;
export declare function useToast(options?: { position?: string }): { show(msg: string): void };
export declare function formatMoney(n: number, currency: string): string;
