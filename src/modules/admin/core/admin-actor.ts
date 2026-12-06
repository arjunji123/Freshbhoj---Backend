import { AsyncLocalStorage } from 'async_hooks';
import { AdminRole } from './admin-permissions';

export interface AdminActor {
  /** null for the owner (env access code). */
  id: string | null;
  name: string;
  role: AdminRole;
}

/** Set by AdminAuditInterceptor (AsyncLocalStorage.run around the handler) so AdminAuditService.log() can stamp the actor even when a service (not the interceptor) writes the entry. */
export const adminActorStore = new AsyncLocalStorage<{ actor: AdminActor }>();
export const currentAdminActor = (): AdminActor | undefined => adminActorStore.getStore()?.actor;
