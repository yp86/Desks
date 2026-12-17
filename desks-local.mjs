// Stable stdio entry point for existing local MCP configurations.
import {pathToFileURL} from 'node:url';
import {serve} from './generated/local/client.js';
export {createLocalTools,serve} from './generated/local/client.js';

if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) await serve();
