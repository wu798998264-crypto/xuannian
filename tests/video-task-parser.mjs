// Opt in to loopback only inside the isolated test host, never in the shipped app.
import {pathToFileURL} from 'node:url';
import {join} from 'node:path';
const { createYunxVideoParser: create }=await import(pathToFileURL(join(process.env.XUANNIAN_VIDEO_TEST_ROOT,'integration/apps/desktop/yunx-video-parser.mjs')).href);
export function createYunxVideoParser(options) {
  return create({...options,allowTestLoopback:true});
}
