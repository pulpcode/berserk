import type { FastifyInstance } from 'fastify';
import { networkPreview } from '../connectors/network-approval.js';
import type { ConnectorService } from '../connectors/service.js';
import { connectorConflict, connectorInvalid } from '../connectors/validation.js';
import type { ConnectorRouteOptions } from './connector-routes.js';

export function connectorNetworkRoutes(app: FastifyInstance, service: ConnectorService, options: ConnectorRouteOptions) {
  const id = {type:'string', minLength:1, maxLength:160, pattern:'^[a-zA-Z0-9_-]+$'};
  app.post<{Params:{connectorId:string}; Body:{expectedRevisionId:string}}>(
    '/api/admin/connections/:connectorId/network-preview',
    {schema:{
      params: {type:'object', properties:{connectorId:id}, required:['connectorId'], additionalProperties:false},
      body: {type:'object', properties:{expectedRevisionId:id}, required:['expectedRevisionId'], additionalProperties:false},
    }},
    async request => {
      const actor = options.actor(request);
      const {connectorId} = request.params;
      const {revision} = service.detail(actor, connectorId);
      if (revision.kind !== 'mcp') throw connectorInvalid();
      if (revision.revisionId !== request.body.expectedRevisionId) throw connectorConflict();
      const preview = await networkPreview(revision);
      if (service.detail(actor, connectorId).revision.revisionId !== revision.revisionId) throw connectorConflict();
      return preview;
    },
  );
}
