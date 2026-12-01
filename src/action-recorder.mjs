import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

// OpenScreen v2.4 public setPointerTrack contract: milliseconds + window fractions.
export function pointerTrack(timeline) {
  return { recordingStartedAt: timeline.startedAt, events: timeline.events
    .filter(e => e.status === 'ok' && e.windowPoint && e.windowFrame?.width > 0 && e.windowFrame?.height > 0)
    .map(e => ({ at:e.wallTimeMs, x:e.windowPoint[0]/e.windowFrame.width,
      y:e.windowPoint[1]/e.windowFrame.height, click:e.type === 'click' }))
    .filter(e => e.x >= 0 && e.x <= 1 && e.y >= 0 && e.y <= 1) };
}
export class ActionRecorder {
  active = null;
  async start({outputDir,startedAt=Date.now(),targetId, ...capture}) {
    if(this.active) throw new Error('A recording is already active');
    outputDir ||= path.join(os.homedir(), 'Downloads/1Act/demo', String(Date.now()));
    fs.mkdirSync(outputDir,{recursive:true,mode:0o700});
    const journalPath=path.join(outputDir,'actions.ndjson');
    const fd=fs.openSync(journalPath,'wx',0o600); fs.closeSync(fd);
    this.active={version:1,startedAt,targetId,...capture,outputDir,journalPath,events:[]};
    return {startedAt,outputDir};
  }
  append(event) {
    if(!this.active) return;
    const entry={scale:this.active.scale ?? null,wallTimeMs:Date.now(),monotonicMs:performance.now(),...event};
    fs.appendFileSync(this.active.journalPath,JSON.stringify(entry)+'\n');
    this.active.events.push(entry);
  }
  async stop(extra={}) {
    if(!this.active) throw new Error('No active recording');
    const timeline={...this.active,...extra,stoppedAt:Date.now()};
    const timelinePath=path.join(timeline.outputDir,'timeline.json');
    fs.writeFileSync(timelinePath,JSON.stringify(timeline,null,2),{mode:0o600});
    fs.writeFileSync(path.join(timeline.outputDir,'pointer-track.json'),JSON.stringify(pointerTrack(timeline),null,2),{mode:0o600});
    this.active=null;
    return {videoPath:timeline.videoPath,timelinePath,startedAt:timeline.startedAt};
  }
}
