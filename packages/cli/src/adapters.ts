import type { FrameworkAdapter } from "@bumpscope/core";
import { angularAdapter } from "@bumpscope/framework-angular";
import { reactAdapter } from "@bumpscope/framework-react";
import { vueAdapter } from "@bumpscope/framework-vue";

/** Framework adapters are registered here; the core never imports framework packages. */
export const adapters: FrameworkAdapter[] = [reactAdapter, angularAdapter, vueAdapter];
