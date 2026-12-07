export interface ButtonProps { size?: "sm" | "md" | "lg"; variant: string; onClick?: () => void }
export declare function Button(props: ButtonProps): JSX.Element;
export interface CardProps { title: string; subtitle: string }
export declare function Card(props: CardProps): JSX.Element;
export declare function useThing(id: number): number;
export declare function formatDate(d: Date, locale: string): string;
/** @deprecated use stable2 */
export declare function stable(renamedA: number, b?: string): void;
