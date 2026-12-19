import { config } from "zod";

// Zod probes for eval with `new Function("")` when it builds its first object
// schema. The page's Content-Security-Policy blocks eval, and the browser reports
// the caught probe as a violation; jitless skips the probe. Next.js runs this file
// before any other client code.
config({ jitless: true });
