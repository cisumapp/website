import { NextResponse } from 'next/server';

export const runtime = 'nodejs';
export const dynamic = 'force-static';

// Android App Links: lets https://www.cisum.studio/song and /playlist open the installed app.
// The fingerprint is the release signing key's; cisum's "Android release" workflow prints it.
const ASSET_LINKS = [
  {
    relation: ['delegate_permission/common.handle_all_urls'],
    target: {
      namespace: 'android_app',
      package_name: 'aaravgupta.cisum',
      sha256_cert_fingerprints: ['12:B7:2E:25:A0:69:10:05:B1:46:5A:B4:8B:FA:70:FB:2A:E9:52:96:4E:B9:DE:4B:DB:34:47:24:22:34:A6:5E'],
    },
  },
];

export function GET() {
  return NextResponse.json(ASSET_LINKS);
}
