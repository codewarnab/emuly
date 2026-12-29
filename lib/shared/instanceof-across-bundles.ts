/**
 * Makes `error instanceof type` true also for an error from another copy of the same class.
 *
 * Next puts lib/ into separate bundles for pages, route handlers and instrumentation.ts. One process loads
 * all three, so it has three copies of each class. Two objects are shared on globalThis: the phone service that
 * the sync gate and the poller use (latestPhoneControl in phone-control.ts), and the runner links
 * (phone-runner.ts). So a bundle can catch an error that another bundle made. A plain `instanceof` is then
 * false, and the user gets the wrong message. An error class that crosses one of these two needs this mark.
 *
 * `name` must be unique: it is the mark that all copies share. A subclass keeps the normal check.
 */
export function instanceofAcrossBundles(type: new (...args: never[]) => Error, name: string) {
  const mark = Symbol.for(`emuly.class.${name}`);
  const own = (candidate: unknown, value: unknown) => Function.prototype[Symbol.hasInstance].call(candidate as () => void, value);
  Object.defineProperty(type.prototype, mark, { value: true });
  Object.defineProperty(type, Symbol.hasInstance, { value(this: unknown, value: unknown) {
    // `this` is a subclass when only the subclass is asked. Its parent's mark proves nothing about it.
    return own(this, value) || (this === type && typeof value === "object" && value !== null && mark in value);
  } });
}
