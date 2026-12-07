// Structural stand-in for DefineComponent: a constructor whose instance has $props (no dependency on vue's types).
interface Comp<P> { new (...args: any[]): { $props: P } }
export declare const UiButton: Comp<{ size?: "sm" | "lg"; label?: string; disabled?: boolean; onClick?: (e: Event) => void; key?: string; class?: string }>;
export declare const UiCard: Comp<{ title: string; outlined?: boolean }>;
export declare const UiOld: Comp<{ a?: number }>;
export declare function useToast(options?: { duration?: number; position?: string }): { show(msg: string): void };
export declare function formatMoney(n: number): string;
