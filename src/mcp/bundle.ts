// Entry for the packaged Claude Desktop extension (scripts/build-mcpb.ts bundles this file and everything it
// imports into one JavaScript module). Importing it starts the read-only server on stdio.
import { main } from './server.ts';

await main();
