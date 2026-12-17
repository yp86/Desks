import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

const probe=fileURLToPath(new URL('../test/backend/bin/Release/net10.0/Desks.Probe.dll',import.meta.url));

// The public commands must work in a clean checkout as well as after verify.
// Keep build logs off stdout, which belongs to the JSON contract envelope.
export function buildProbe() {
  const project=fileURLToPath(new URL('../test/backend/Desks.Probe.csproj',import.meta.url));
  try {
    execFileSync('dotnet',['build',project,'-c','Release','--nologo','-v:q'],{
      encoding:'utf8',windowsHide:true,timeout:180000,stdio:'pipe',
    });
  } catch(error) {
    throw new Error('C# 검사 프로젝트 빌드 실패 · '+(error.stdout || error.stderr || error.message));
  }
}

export function runProbe(document) {
  return JSON.parse(execFileSync('dotnet',[probe],{
    encoding:'utf8',windowsHide:true,timeout:60000,maxBuffer:32*1024*1024,
    input:JSON.stringify(document),
  }));
}
