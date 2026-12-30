export function assertPageScriptAllowed(enabled: boolean, script: unknown, action = 'eval'): asserts script is string {
  if (!enabled) {
    throw new Error(action + ' action is disabled. Set policies.allowPageScripts=true in .ghostrun/config.json only for trusted flows.');
  }
  if (typeof script !== 'string' || !script.trim()) throw new Error(action + ': value must be a JavaScript expression or body');
}
