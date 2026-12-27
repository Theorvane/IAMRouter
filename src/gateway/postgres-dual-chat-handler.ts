import {
  createPostgresDirectChatHandler,
  type PostgresDirectChatHandlerPorts,
} from './postgres-direct-chat-handler.ts';

export interface PostgresDualRouteChatHandlerPorts
  extends Omit<
    PostgresDirectChatHandlerPorts,
    | 'invokeOpenRouter'
    | 'invokeOpenRouterTextStream'
    | 'invokeOpenRouterFunctionStream'
    | 'resolveVerifiedProviderSlug'
  > {}

/** Compose both stored route kinds; caller owns migrations, secrets, limits, and resources. */
export async function createPostgresDualRouteChatHandler(
  ports: PostgresDualRouteChatHandlerPorts,
): Promise<(request: Request) => Promise<Response>> {
  return createPostgresDirectChatHandler(ports);
}
