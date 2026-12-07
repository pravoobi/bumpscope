import type { Report } from "../types";

export const renderJson = (report: Report): string => JSON.stringify(report, null, 2) + "\n";
