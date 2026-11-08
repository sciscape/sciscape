import { productionDeps } from "../_shared/config.ts";
import { createHandler } from "./handler.ts";

Deno.serve(createHandler(productionDeps));
