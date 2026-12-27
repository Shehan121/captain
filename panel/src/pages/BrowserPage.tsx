import { Badge, Banner, Button, LayerCard, Link } from '@cloudflare/kumo';
import { api, useAction, useApi, type BrowserId, type BrowsersInfo } from '../api';
import { Page, Waiting } from '../Page';

const ABOUT: Record<BrowserId, { name: string; about: string; source: string }> = {
  chromium: {
    name: 'Patchright Chromium',
    about: 'Comes with Captain. Every published result was measured with it.',
    source: 'https://github.com/Kaliiiiiiiiii-Vinyzu/patchright'
  },
  'fingerprint-chromium': {
    name: 'fingerprint-chromium (beta)',
    about: 'Reports other CPU cores and memory each time it opens. A 160 MB download that takes 800 MB on disk. Solve rates are not measured yet.',
    source: 'https://github.com/adryfish/fingerprint-chromium'
  }
};

export function BrowserPage() {
  // Asks again on its own, to follow a download.
  const { data, error, reload } = useApi<BrowsersInfo>('/browser', 3000);
  const { run, busy } = useAction();
  const pick = (id: BrowserId) => run(async () => { await api('/browser', 'PUT', { id }); reload(); }, `${ABOUT[id].name} selected`);
  const waiting = data?.browsers.find(({ id, status }) => id === data.choice && status !== 'ready');

  return (
    <Page title="Browser" about="The browser that solves captchas. A change applies to new tasks; running ones finish in the browser they started in.">
      {!data ? <Waiting error={error} /> : (
        <>
          {waiting && (
            <Banner variant={waiting.status === 'installing' ? 'default' : 'error'}>
              {waiting.status === 'installing' ? 'Downloading.' : `The download failed: ${waiting.error ?? 'the browser is not installed'}.`} Tasks use Patchright Chromium until it is ready.
            </Banner>
          )}
          <LayerCard className="divide-y divide-kumo-hairline bg-kumo-base">
            {data.browsers.map(({ id, status }) => {
              const { name, about, source } = ABOUT[id];
              const chosen = id === data.choice;
              return (
                <div key={id} className="flex flex-wrap items-center gap-x-5 gap-y-3 px-5 py-4">
                  <div className="grid min-w-48 flex-1 gap-0.5">
                    <h2 className="text-lg font-semibold">{name}</h2>
                    <p className="text-kumo-subtle">
                      {status === 'unsupported' ? 'Has no build for this system. It needs Linux or Docker on an x64 processor.' : about}{' '}
                      <Link href={source} target="_blank" rel="noreferrer">Source</Link>
                    </p>
                  </div>
                  {chosen && status === 'ready' && <Badge variant="success">In use</Badge>}
                  {chosen && status === 'installing' && <Badge>Downloading</Badge>}
                  {(!chosen || status === 'failed' || status === 'missing') && status !== 'unsupported' && (
                    <Button disabled={busy} aria-label={`${chosen ? 'Try again' : 'Use'}: ${name}`} onClick={() => pick(id)}>
                      {chosen ? 'Try again' : 'Use this'}
                    </Button>
                  )}
                </div>
              );
            })}
          </LayerCard>
        </>
      )}
    </Page>
  );
}
