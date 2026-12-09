import { LoginSpec, LogoutSpec } from '@noemata/specs/api/api.ts';
import { defaultDatabaseOf } from '@noemata/client/default_database.ts';
import { sessionUserFor } from '@noemata/deployment/auth/request_identity.ts';
import { ForbiddenError } from '@noemata/tinyschema/oats';
import type { UnauthenticatedAPI } from './auth_context.ts';
import { validateAuth } from './validate_auth.ts';

export function registerAuthRoutes(api: UnauthenticatedAPI): void {
  api
    .post('/internal/auth/login', { spec: LoginSpec.post }, async (req, response) => {
      const { config, security } = req.context;
      const signIn = security.authentication.sign_in;
      if (!signIn) {
        throw new ForbiddenError('Sign-in is not enabled on this server (`api.authentication`).');
      }
      const auth = req.params.body.basic;

      // Validated before it reaches the session. The stateless store serializes
      // a mutated session into the `Set-Cookie` on the way out — including on
      // the 401 — so assigning first would persist a credential the database
      // just rejected.
      await validateAuth(
        req.context.channel,
        auth,
        defaultDatabaseOf(config.db),
        req.context.signal,
      );

      await req.context.activeSession.signIn(sessionUserFor(signIn, auth));
      return response.reply(200).json({ acknowledged: true });
    })
    .post('/internal/auth/logout', { spec: LogoutSpec.post }, async (request, response) => {
      await request.context.activeSession.signOut();
      return response.reply(200).json({ acknowledged: true });
    });
}
