export interface ButtonProps { size?: "sm" | "md"; variant?: string; onClick?: () => void; legacy?: boolean }
export declare function Button(props: ButtonProps): JSX.Element;
export interface CardProps { title?: string }
export declare function Card(props: CardProps): JSX.Element;
export declare function useThing(id: string): number;
export declare function formatDate(d: Date): string;
export declare function oldFn(): void;
export declare function stable(a: number, b?: string): void;
