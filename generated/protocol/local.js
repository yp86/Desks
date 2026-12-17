export { defaultPort, protocol } from './version.js';
export const localMcpName = 'desks-local';
export const disabledLocalMcp = { command: 'node', enabled: false };
export const disableLocalMcp = `mcp_servers.${localMcpName}={command="node",enabled=false}`;
