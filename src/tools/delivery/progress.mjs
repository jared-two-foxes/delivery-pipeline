import { deliveryProgress } from '../../delivery.mjs';
import { defineTool, toolResult } from '../../lib/host/tool.mjs';

export function createDeliveryProgressTool(Type) {
  return defineTool({
    name: 'delivery_next',
    label: 'Inspect delivery progress',
    description: 'Read the next delivery action for a feature without starting work. A complete result requires current authenticated evidence.',
    parameters: Type.Object({ featureId: Type.String({ minLength: 1 }) }, { additionalProperties: false }),
    async execute({ featureId }, host) {
      try {
        const progress = await deliveryProgress(host.cwd, featureId, { signal: host.signal });
        return toolResult({ ok: true, ...progress });
      } catch (error) {
        return toolResult({ ok: false, message: error.message });
      }
    },
  });
}
