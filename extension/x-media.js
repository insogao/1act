// Compatibility aliases. All entry points share the mandatory adapter pipeline.
import { parseXPostId } from './media/sites/x-data.js';
export { parseXPostId };
import { runMedia } from './media/registry.js';
export const resolveXMedia = input => {
  if (!parseXPostId(input)) return Promise.reject(new Error(`Not an X post URL or id: ${input}`));
  return runMedia('resolve', input, {}, { expectedSite: 'x' });
};
export const downloadXMedia = (input, options) => runMedia('download', input, options, { expectedSite: 'x' });
