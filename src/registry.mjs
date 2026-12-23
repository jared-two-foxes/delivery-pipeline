import { createDeliveryProgressTool } from './tools/delivery/progress.mjs';
import Ajv from "ajv";
// Pi supplies its own typebox peer to extensions. Standalone tools use the pinned alias.
import { Type } from "delivery-typebox";
import { createCheckpointTools } from "./tools/checkpoint/tools.mjs";
import { createExecuteAndReviewTools } from "./tools/execute-and-review/tools.mjs";
import { createExecutionRecoveryTools } from "./tools/execution-recovery/tools.mjs";
import { createFeatureValidationTools } from "./tools/feature-validation/tools.mjs";
import { createReviewTool } from "./tools/review/tool.mjs";
import { createScaffoldTools } from "./tools/scaffold/tools.mjs";

/** All delivery tools. */
export function deliveryTools() {
  return [
    ...createScaffoldTools(Type),
    createDeliveryProgressTool(Type),
    ...createExecuteAndReviewTools(Type),
    ...createCheckpointTools(Type),
    ...createFeatureValidationTools(Type),
    ...createExecutionRecoveryTools(Type),
    createReviewTool(Type),
  ];
}

/** JSON Schema validation with a per-schema compile cache. `strict: false` tolerates TypeBox's extra keywords. */
export function createValidator() {
  const ajv = new Ajv({ strict: false, allErrors: true });
  const compiled = new WeakMap();
  return (schema, value) => {
    let check = compiled.get(schema);
    if (!check) compiled.set(schema, (check = ajv.compile(schema)));
    return check(value) ? true : check.errors ?? ["invalid"];
  };
}
