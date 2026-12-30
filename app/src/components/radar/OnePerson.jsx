// Everything about one person who waits: who, on which network, their words, the ready answer and
// the two buttons (docs/ux/radar-frame.md, "Two tidy pages"). "Discovered" shows it as a card, one
// under the other; "Replies to you" shows it beside the list. `radar` carries what the page knows.
import { Fragment, useEffect, useState } from 'react';
import { Ban, Copy, Send, ShieldCheck, TriangleAlert, X } from 'lucide-react';
import { laneLabel } from '../../lib/failureCopy.js';
import { fmtWhenIn, isAbsoluteHttpUrl } from '../../lib/format.js';
import { postIsGone, signalKeyOf } from '../../lib/radarList.js';
import { canAnswer, itemKind, replyRoute } from '../../lib/replies.js';
import { draftOf, setDraft, useDraft } from '../../lib/replyDrafts.js';
import { idOf, postIdOf, threadOf } from '../../lib/replyQueue.js';
import { whoWrote } from '../../lib/replyText.js';
import { isAccountName, WATCH_LANES, watchedOn } from '../../lib/watchlist.js';
import { LINE_AMBER, LINE_INFO } from '../ClashLine.jsx';
import RadarMachine from './RadarMachine.jsx';
import ReplyField from './ReplyField.jsx';
import { CopyDraft, OpenThere, PANEL, PostLink, WholeTalk } from './ReplyList.jsx';
import { Body, LaneGlyph, LINE_BUTTON, ProjectChip, QUIET, Stars, Talk, TEXT_LINK, Tools } from './ReplyParts.jsx';
import { spamReason } from './SpamRow.jsx';

const QUIET_BIG = `${LINE_BUTTON} h-9 max-sm:justify-center`;
export const suggestionOf = (item) => String((item.ask ? item.ask.finalText || item.ask.draft : item.group === 'find' ? item.find.draft?.text : '') || '').trim();

// A long handle breaks behind the @, not in the middle of its network's name.
const breakable = (name) => name.split(/(?<=.@)/).map((x, i) => <Fragment key={i}>{i ? <wbr /> : null}{x}</Fragment>);
// The name is what the eye lands on.
function Who({ item, t }) {
  const lane = laneLabel(item.platform || item.lane);
  const kind = item.group === 'find' ? (item.mention ? 'mentions' : 'asks') : item.group === 'check' ? 'found' : ['review', 'zap', 'repost'].includes(itemKind(item)) ? itemKind(item) : 'answers';
  return (
    <div className="flex min-w-0 items-start gap-2.5">
      <span className="mt-0.5"><LaneGlyph lane={item.platform || item.lane} size={20} /></span>
      <div className="min-w-0">
        <p className="flex flex-wrap items-center gap-2"><b className="min-w-0 break-words text-[15px]" dir="auto">{breakable(whoWrote(item, t))}</b>{itemKind(item) === 'review' && Number(item.rating) > 0 ? <Stars n={Number(item.rating)} /> : null}<ProjectChip item={item} /></p>
        {item.group === 'check' && !item.author && !item.ts ? null : <p className={QUIET}>{t(`radar.one.where.${kind}`, { lane })}{item.ts ? <>, <time dateTime={item.ts} className="tabular-nums">{fmtWhenIn(item.ts)}</time></> : null}</p>}
      </div>
    </div>
  );
}

// `gone`: a check or the agent took the person off the list meanwhile. `isDone`: answered already,
// so only the details are shown. `focus`: a number that changes when the cursor should go into the
// field. `lead`: what stands on top (the way back to the list on a phone).
export default function OnePerson({ item, radar, gone = false, isDone = false, focus = 0, lead = null, onNext = null, nextWords = null }) {
  const { t, project, data, config, allClients, accounts, me, agentLive, native, threadOfRadar, signalOf, postOf, findActs, replyActs, watchlist, replies, leave, onAllDone, onNavigate, onOpenPost, machine } = radar;
  const [card, setCard] = useState(false); // everything Radar knows about a find
  const [liked, setLiked] = useState(false);
  const id = idOf(item, project);
  // The agent's words stand in the field, ready to send or to change, and never over his own.
  const suggestion = gone ? '' : suggestionOf(item);
  useEffect(() => { if (suggestion && !draftOf(id).trim()) setDraft(id, suggestion); }, [id, suggestion]);
  const text = useDraft(id);

  const { find, ask = null, twins = [] } = item;
  const acts = item.group ? findActs : replyActs;
  const postGone = postIsGone(ask);
  const onPost = Boolean(!item.group && item.campaign && item.postId);
  const url = item.group ? findActs.urlFor(item) : null;
  const lane = laneLabel(item.platform || item.lane);
  const sendsHere = ask ? ask.kind !== 'handoff' : item.group ? native(item) : true;
  const answerable = item.group || (replyRoute(item) === 'radar' ? Boolean(threadOfRadar(item)) : canAnswer(item, { onPost }));
  const before = item.group ? [] : threadOf(item, data);
  const said = item.clientName || me;
  const ignore = () => { leave(item); if (item.group) findActs.ignore(item); else replyActs.done(item); };
  const there = async () => { if (item.group === 'find') { leave(item); findActs.elsewhere(item); } else if (await replyActs.there(item)) leave(item); };
  const canWatch = find && !allClients && WATCH_LANES.includes(find.source) && isAccountName(find.source, find.author) && !watchedOn(watchlist.list, find.source, find.author);
  const search = (find || signalOf(item))?.matchedQuery;
  const query = search ? (config.queries || []).find((q) => q?.id === search)?.label : null;
  // Why somebody on show is no longer on the list: said as it is, with who took care of it.
  const ended = gone && !item.group ? (data?.settled || []).find((x) => x.item && idOf(x.item, project) === id) : null;
  const goneWords = item.group ? t('radar.one.goneNow') : !ended ? t('replies.gone.off') : ended.actor && ended.actor !== 'owner' ? t('replies.gone.agent', { name: String(ended.actor).replace(/^agent:/, '') }) : t('replies.gone.settled');
  const label = ask?.kind === 'question' ? t('radar.one.field.question') : suggestion && text === suggestion ? t('radar.one.field.suggested') : t(sendsHere ? 'radar.one.field.public' : 'radar.one.field.copy');
  const drop = <button type="button" onClick={ignore} className={QUIET_BIG}><X size={14} aria-hidden="true" />{t('replies.ignore')}</button>;
  const samePost = onPost ? replies.filter((i) => postIdOf(i, project) === postIdOf(item, project)) : [];
  const cardOf = find || (ask ? null : signalOf(item));
  const details = (card || isDone || item.postIdea) && cardOf;
  const ours = item.group === 'back' && find.replied ? postOf(find.replied) : null;
  return (
    <section aria-label={whoWrote(item, t)} data-reply-open={item.commentId} className={`${PANEL} min-w-0 space-y-3.5 p-3.5 sm:px-6 sm:py-5`}>
      {lead}
      {ask && !postGone ? <div data-check={ask.kind} className={LINE_INFO}><ShieldCheck size={15} className="shrink-0 text-brand dark:text-brand-light" aria-hidden="true" /><span className="min-w-0 flex-[1_1_11rem]"><b>{t(ask.kind === 'handoff' ? 'radar.one.check.byHand' : 'radar.one.check')}</b> {ask.kind === 'question' ? ask.question : ask.reasonLine}</span></div> : null}
      {item.held?.by === 'spam' ? <div className={LINE_AMBER}><Ban size={15} className="shrink-0" aria-hidden="true" /><span className="min-w-0 flex-[1_1_11rem]"><b>{t('radar.one.spam.held')}</b> {spamReason(item, t)}</span><button type="button" onClick={() => replyActs.back(item)} className={LINE_BUTTON}>{t('radar.one.spam.not')}</button></div> : null}
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1"><Who item={item} t={t} /></div>
        {gone || isDone ? null : (
          <Tools
            item={{ ...item, permalink: url || item.permalink }} actions={data?.actions} acts={replyActs}
            liked={liked} onLiked={setLiked}
            onThere={ask ? null : there} onGone={() => leave(item)} samePost={samePost} onAllDone={() => { onAllDone(samePost); replyActs.doneMany(samePost); }}
            onSpam={!item.group && !item.held ? () => { leave(item); replyActs.spam(item); } : null}
            onNever={(find || !item.group) && item.author ? () => { leave(item); acts.never(item); } : null}
            onWatch={canWatch ? () => watchlist.watch(find.source, find.author) : null}
            onOpenRadar={cardOf && !card ? () => setCard(true) : null}
            onDraft={find && item.group === 'find' && agentLive && !find.draft ? () => findActs.draft(item) : null}
          />
        )}
      </div>
      {twins.length ? <p className={QUIET}>{t('radar.two.also')} {twins.map((s, i) => <span key={signalKeyOf(s)}>{i ? ', ' : ''}<a href={isAbsoluteHttpUrl(s.url) ? s.url : undefined} target="_blank" rel="noopener noreferrer" className={TEXT_LINK}>{laneLabel(s.source)}</a></span>)}</p> : null}
      {onPost ? <p className="text-sm">{t('radar.one.toPost')} <PostLink item={item} project={project} onOpenPost={onOpenPost} t={t} className="max-w-full" /></p> : query ? <p className={QUIET}>{t('radar.one.bySearch')} <b className="font-semibold">{t('radar.two.quoted', { label: query })}</b></p> : null}
      {onPost && item.parentId ? <WholeTalk key={id} item={item} project={project} me={said} before={before} t={t} /> : <Talk rows={before} me={said} />}
      {ours?.caption ? <Talk rows={[{ own: true, text: ours.caption, ts: ours.postedAt }]} me={said} /> : null}
      {details ? null : <Body key={`b-${id}`} text={item.text} large />}
      {postGone ? (
        <div className="space-y-3">
          <div role="status" className={LINE_INFO}><TriangleAlert size={14} className="shrink-0" aria-hidden="true" /><span className="min-w-0 flex-1">{t('radar.ask.gone')}</span></div>
          {suggestion ? <blockquote className="rounded-xl bg-zinc-100/80 px-3 py-2 text-sm dark:bg-zinc-800/60"><p className={QUIET}>{t('radar.one.field.agent')}</p><p className="whitespace-pre-wrap [overflow-wrap:anywhere]" dir="auto">{suggestion}</p></blockquote> : null}
          <div className="flex flex-wrap items-center gap-2">{drop}{suggestion ? <button type="button" onClick={() => findActs.copyText(suggestion)} className={`${QUIET_BIG} ml-auto`}><Copy size={14} aria-hidden="true" />{t('radar.one.copyAnswer')}</button> : null}</div>
        </div>
      ) : details ? (
        // Everything Radar knows and can do about this find, on the card it always had.
        <div className="space-y-3">
          <RadarMachine {...machine} cardKey={signalKeyOf(cardOf)} />
          {isDone || item.postIdea ? null : <button type="button" onClick={() => setCard(false)} className={LINE_BUTTON}>{t('radar.one.backToAnswer')}</button>}
        </div>
      ) : gone ? (
        <div role="status" className={LINE_AMBER}>
          <span className="min-w-0 flex-[1_1_11rem]">{goneWords}</span>
          <CopyDraft id={id} t={t} />
          <button type="button" onClick={onNext} className={LINE_BUTTON}>{nextWords}</button>
        </div>
      ) : answerable ? (
        <ReplyField
          key={id} item={item} project={project} acts={acts} limits={data?.limits} xMax={allClients ? null : accounts?.x?.postLimit} focus={focus}
          onSent={() => leave(item)} onNavigate={onNavigate} foot={drop}
          SendIcon={sendsHere ? Send : Copy}
          words={item.group ? { label, suggested: suggestion, where: null, send: ask?.kind === 'question' ? t('radar.one.send.tell') : sendsHere ? t('replies.send') : t('radar.one.send.copy', { lane }) } : {}}
        />
      ) : <div className="space-y-3"><OpenThere item={item} onThere={there} t={t} />{drop}</div>}
    </section>
  );
}
