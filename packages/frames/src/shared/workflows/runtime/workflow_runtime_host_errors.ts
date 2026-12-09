/**
 * A lease was requested for a workflow node whose store entry an update had
 * retired after the caller listed the workflow. The caller reads the workflow
 * from a new listing.
 */
/**
 * The routes of a runtime host returned a host route that they hold in
 * service, and they had retired the view node of that route. A further
 * resolve would return the same host route, so the host builds no instance.
 * The update that retires a view node drops the host routes that read it, so
 * this error reports a dependency that a host route does not record.
 */
export class HostRouteViewRetiredError extends Error {
  constructor(frame: string) {
    super(
      `The host route of the frame "${frame}" reads a view that changed after it was resolved.`,
    );
    this.name = 'HostRouteViewRetiredError';
  }

  static is(error: unknown): error is HostRouteViewRetiredError {
    return error instanceof HostRouteViewRetiredError;
  }
}

export class WorkflowNodeRetiredError extends Error {
  constructor(ref: string) {
    super(`The workflow ${ref} changed after it was listed.`);
    this.name = 'WorkflowNodeRetiredError';
  }

  static is(error: unknown): error is WorkflowNodeRetiredError {
    return error instanceof WorkflowNodeRetiredError;
  }
}
