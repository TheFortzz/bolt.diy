import { Suspense, lazy } from 'react';
import { json, type MetaFunction } from '@remix-run/cloudflare';
import { ClientOnly } from 'remix-utils/client-only';
import { BaseChat } from '~/components/chat/BaseChat';

/*
 * The workspace bundle (webcontainer, editor, terminal) is ~1.5 MB. Keep it
 * out of the entry graph so the three start cards paint immediately, then load
 * it right after hydration — BaseChat already renders the same start screen,
 * so the hand-off is invisible.
 */
const Chat = lazy(() =>
  import('~/components/chat/Chat.client').then((module) => ({ default: module.Chat })),
);

export const meta: MetaFunction = () => {
  return [{ title: 'Studio - AI Game Engine' }, { name: 'description', content: 'Create, code, and play custom games with AI Studio.' }];
};

export const loader = () => json({});

export default function Index() {
  /*
   * No panel colour here: the page backdrop is the same layered games-tab
   * magenta set on <html>/<body> in app/styles/index.scss, so the studio is
   * the page background instead of a dark block sitting on top of it.
   */
  return (
    <div className="flex flex-col h-full w-full bg-transparent">
      <ClientOnly fallback={<BaseChat />}>
        {() => (
          <Suspense fallback={<BaseChat />}>
            <Chat />
          </Suspense>
        )}
      </ClientOnly>
    </div>
  );
}
