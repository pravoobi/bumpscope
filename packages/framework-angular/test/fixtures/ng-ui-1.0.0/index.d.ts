import * as i0 from "@angular/core";
export declare class ButtonComponent {
    size: "sm" | "md";
    variant: string;
    legacy: boolean;
    clicked: i0.EventEmitter<MouseEvent>;
    static ɵfac: i0.ɵɵFactoryDeclaration<ButtonComponent, never>;
    static ɵcmp: i0.ɵɵComponentDeclaration<ButtonComponent, "ui-button", never, { "size": { "alias": "size"; "required": false; }; "variant": { "alias": "variant"; "required": false; }; "legacy": { "alias": "legacy"; "required": false; }; }, { "clicked": "clicked"; }, never, ["*"], true, never>;
}
export declare class CardComponent {
    heading: string;
    static ɵfac: i0.ɵɵFactoryDeclaration<CardComponent, never>;
    static ɵcmp: i0.ɵɵComponentDeclaration<CardComponent, "ui-card", never, { "heading": { "alias": "heading"; "required": false; }; }, {}, never, ["*"], true, never>;
}
export declare class TooltipDirective {
    uiTooltip: string;
    position: string;
    static ɵfac: i0.ɵɵFactoryDeclaration<TooltipDirective, never>;
    static ɵdir: i0.ɵɵDirectiveDeclaration<TooltipDirective, "[uiTooltip]", never, { "uiTooltip": { "alias": "uiTooltip"; "required": false; }; "position": { "alias": "position"; "required": false; }; }, {}, never, never, true, never>;
}
export declare class DatePipe {
    transform(value: Date, format?: string): string;
    static ɵfac: i0.ɵɵFactoryDeclaration<DatePipe, never>;
    static ɵpipe: i0.ɵɵPipeDeclaration<DatePipe, "uiDate", true>;
}
export declare class UiModule {
    static ɵfac: i0.ɵɵFactoryDeclaration<UiModule, never>;
    static ɵmod: i0.ɵɵNgModuleDeclaration<UiModule, never, [typeof ButtonComponent], [typeof ButtonComponent]>;
}
export declare class BadgeComponent {
    label: string;
    static ɵfac: i0.ɵɵFactoryDeclaration<BadgeComponent, never>;
    static ɵcmp: i0.ɵɵComponentDeclaration<BadgeComponent, "ui-badge", never, { "label": { "alias": "label"; "required": false; }; }, {}, never, never, true, never>;
}
