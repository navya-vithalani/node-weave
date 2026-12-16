import { useEffect, useMemo, useRef, useState } from 'react';
import type {
  ChatResponse,
  Chunk,
  ChunkStore,
  Exchange,
  ExchangeTurn,
  IntentTag,
  OriginalStructure,
} from '../types/schema';
import { getTopicInsights } from '../lib/graphIds';
import { embedText } from '../lib/embeddings';
import { retrieveTopK } from '../lib/retrieval';
import { DEMO_PROMPT_PRESETS, matchDemoPreset } from '../lib/demoChat';

interface ChatPanelProps {
  structure: OriginalStructure;
  chunkStore: ChunkStore;
  isDemo?: boolean;
  exchanges: Exchange[];
  activeExchangeId: string | null;
  onExchangesChange: (exchanges: Exchange[]) => void;
  onActiveExchangeChange: (exchangeId: string | null) => void;
  onAddInsight: (text: string, sourceIds: string[]) => string | void;
  onSelectSource: (sourceId: string) => void;
}

type DeskView = 'compose' | 'exchanges' | 'exchange';

const INTENT_OPTIONS: Array<{ id: IntentTag; label: string; hint: string }> = [
  { id: 'doubt', label: 'Doubt', hint: 'Clarify a concept or verify a detail' },
  { id: 'connect', label: 'Connect', hint: 'Link ideas across topics' },
  { id: 'edit', label: 'Edit', hint: 'Guide changes to your map' },
  { id: 'other', label: 'Other', hint: 'Diagrams, summaries, or open asks' },
];

function IntentIcon({ intent }: { intent: IntentTag }) {
  if (intent === 'doubt') {
    return (
      <svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M5.75 6a2.25 2.25 0 1 1 3.7 1.72c-.78.64-1.45 1.15-1.45 2.03" />
        <circle cx="8" cy="12.5" r="0.65" fill="currentColor" stroke="none" />
      </svg>
    );
  }
  if (intent === 'connect') {
    return (
      <svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="1.45" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <circle cx="5.5" cy="8" r="3" />
        <circle cx="10.5" cy="8" r="3" />
      </svg>
    );
  }
  if (intent === 'edit') {
    return (
      <svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="1.45" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M11.2 2.6a1.4 1.4 0 0 1 2 2L5.5 12.3l-2.8.7.7-2.8 7.8-7.6Z" />
        <path d="m9.8 4 2 2" />
      </svg>
    );
  }
  return (
    <svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="1.45" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M8 2v12M2 8h12M3.8 3.8l8.4 8.4M12.2 3.8l-8.4 8.4" opacity="0.85" />
    </svg>
  );
}

function tokenize(value: string): string[] {
  return value.toLocaleLowerCase().match(/[a-z0-9]{2,}/g) ?? [];
}

function classifyIntent(query: string, response?: Partial<ChatResponse>): IntentTag {
  const q = query.toLocaleLowerCase();
  if (
    q.includes('connect')
    || q.includes('link')
    || q.includes('relate')
    || q.includes('relationship')
    || q.includes('compare')
    || q.includes('bridge')
    || q.includes('between')
    || (response?.sourceIds && response.sourceIds.length >= 3)
  ) {
    return 'connect';
  }
  if (
    q.includes('edit')
    || q.includes('change')
    || q.includes('rename')
    || q.includes('update')
    || q.includes('fix')
    || q.includes('merge')
    || q.includes('split')
    || q.includes('remove')
    || q.includes('add a ')
    || q.includes('add topic')
    || q.includes('add subtopic')
    || Boolean(response?.correctionFlag)
  ) {
    return 'edit';
  }
  if (
    q.includes('draw')
    || q.includes('diagram')
    || q.includes('sketch')
    || q.includes('visual')
    || q.includes('ascii')
    || q.includes('summarize')
    || q.includes('summary')
    || Boolean(response?.asciiDrawing)
  ) {
    return 'other';
  }
  if (
    q.includes('?')
    || q.startsWith('why')
    || q.startsWith('how')
    || q.startsWith('what')
    || q.startsWith('when')
    || q.startsWith('where')
    || q.includes('explain')
    || q.includes('doubt')
    || q.includes('confused')
  ) {
    return 'doubt';
  }
  return 'other';
}

function lexicalChunkSearch(query: string, chunks: Chunk[], limit = 5): Chunk[] {
  const terms = new Set(tokenize(query));
  if (!terms.size) return [];
  return chunks
    .map((chunk) => {
      const text = chunk.text.toLocaleLowerCase();
      const score = [...terms].reduce((total, term) => total + (text.includes(term) ? 1 : 0), 0);
      return { chunk, score };
    })
    .filter((result) => result.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map(({ chunk }) => chunk);
}

function buildRelevantJsonSlice(structure: OriginalStructure, query: string): string {
  const terms = new Set(tokenize(query));
  const rankedTopics = structure.topics.map((topic) => {
    const insights = getTopicInsights(structure, topic);
    const topicText = `${topic.name} ${topic.summary} ${insights.map((i) => `${i.name} ${i.summary}`).join(' ')}`;
    const topicScore = tokenize(topicText).filter((term) => terms.has(term)).length;
    const rankedSubtopics = topic.subtopics.map((subtopic) => ({
      subtopic,
      score: tokenize(`${subtopic.name} ${subtopic.summary} ${subtopic.points.join(' ')}`)
        .filter((term) => terms.has(term)).length,
    })).sort((a, b) => b.score - a.score);
    return { topic, topicScore, rankedSubtopics, insights };
  });
  const selectedTopics = rankedTopics
    .filter(({ topicScore, rankedSubtopics }) => topicScore > 0 || rankedSubtopics.some(({ score }) => score > 0))
    .sort((a, b) => b.topicScore + (b.rankedSubtopics[0]?.score ?? 0) - (a.topicScore + (a.rankedSubtopics[0]?.score ?? 0)))
    .slice(0, 3);

  if (selectedTopics.length === 0) {
    const overviewTopics = structure.topics.slice(0, 12).map((topic) => ({
      id: topic.id,
      name: topic.name,
      summary: topic.summary,
      subtopics: topic.subtopics.map((subtopic) => ({
        id: subtopic.id,
        name: subtopic.name,
        summary: subtopic.summary,
        points: subtopic.points.slice(0, 3),
      })),
      customInsights: getTopicInsights(structure, topic),
    }));
    return JSON.stringify({
      topics: overviewTopics,
      connections: structure.connections,
    });
  }

  const includedNodeIds = new Set<string>();
  const topics = selectedTopics.map(({ topic, topicScore, rankedSubtopics, insights }) => {
    includedNodeIds.add(topic.id);
    const selectedSubtopics = topicScore > 0
      ? topic.subtopics
      : rankedSubtopics.filter(({ score }) => score > 0).slice(0, 5).map(({ subtopic }) => subtopic);
    selectedSubtopics.forEach((subtopic) => includedNodeIds.add(subtopic.id));
    const relevantInsights = insights.filter((insight) =>
      insight.anchorTopicId === topic.id || includedNodeIds.has(insight.anchorTopicId)
    );
    relevantInsights.forEach((insight) => includedNodeIds.add(insight.id));
    return { ...topic, subtopics: selectedSubtopics, customInsights: relevantInsights };
  });

  return JSON.stringify({
    topics,
    connections: structure.connections.filter((connection) =>
      includedNodeIds.has(connection.source) || includedNodeIds.has(connection.target)
    ),
  });
}

function normalizeSourceIds(
  rawIds: unknown,
  structure: OriginalStructure,
  chunkStore: ChunkStore,
): { sourceIds: string[]; extraChunkIds: string[] } {
  if (!Array.isArray(rawIds)) return { sourceIds: [], extraChunkIds: [] };

  const validIds = new Set<string>();
  const nameToId = new Map<string, string>();
  for (const topic of structure.topics) {
    validIds.add(topic.id);
    nameToId.set(topic.name.toLocaleLowerCase(), topic.id);
    for (const subtopic of topic.subtopics) {
      validIds.add(subtopic.id);
      nameToId.set(subtopic.name.toLocaleLowerCase(), subtopic.id);
    }
    for (const insight of getTopicInsights(structure, topic)) {
      validIds.add(insight.id);
      nameToId.set(insight.name.toLocaleLowerCase(), insight.id);
    }
  }
  const validChunkIds = new Set(chunkStore.chunks.map((chunk) => chunk.id));

  const sourceIds: string[] = [];
  const extraChunkIds: string[] = [];
  const seenSources = new Set<string>();
  const seenChunks = new Set<string>();

  for (const item of rawIds) {
    if (typeof item !== 'string') continue;
    const raw = item.trim();
    if (!raw) continue;

    let resolvedNodeId: string | undefined;
    if (validIds.has(raw)) {
      resolvedNodeId = raw;
    } else {
      const stripped = raw.replace(/^(?:topic|subtopic|customInsight):/, '');
      const decoded = (() => {
        try { return decodeURIComponent(stripped); } catch { return stripped; }
      })();
      if (validIds.has(decoded)) {
        resolvedNodeId = decoded;
      } else {
        resolvedNodeId = nameToId.get(raw.toLocaleLowerCase());
      }
    }

    if (resolvedNodeId) {
      if (!seenSources.has(resolvedNodeId)) {
        seenSources.add(resolvedNodeId);
        sourceIds.push(resolvedNodeId);
      }
    } else if (validChunkIds.has(raw) && !seenChunks.has(raw)) {
      seenChunks.add(raw);
      extraChunkIds.push(raw);
    }
  }

  return { sourceIds, extraChunkIds };
}

function findSourceLabel(structure: OriginalStructure, sourceId: string): string {
  for (const topic of structure.topics) {
    if (topic.id === sourceId) return topic.name;
    const subtopic = topic.subtopics.find((item) => item.id === sourceId);
    if (subtopic) return subtopic.name;
    const insight = getTopicInsights(structure, topic).find((item) => item.id === sourceId);
    if (insight) return insight.name;
  }
  return sourceId;
}

function getLocalAnswer(
  query: string,
  chunks: Chunk[],
  structure: OriginalStructure,
): { answer: string; chunkIds: string[]; sourceIds: string[] } {
  const chunkMatches = lexicalChunkSearch(query, chunks, 3);
  const terms = new Set(tokenize(query));

  const mapMatches: Array<{ id: string; title: string; body: string; score: number }> = [];
  if (terms.size > 0) {
    for (const topic of structure.topics) {
      const topicHaystack = `${topic.name} ${topic.summary}`.toLocaleLowerCase();
      const topicScore = [...terms].reduce((sum, term) => sum + (topicHaystack.includes(term) ? 1 : 0), 0);
      if (topicScore > 0) {
        mapMatches.push({ id: topic.id, title: topic.name, body: topic.summary, score: topicScore });
      }
      for (const subtopic of topic.subtopics) {
        const subHaystack = `${subtopic.name} ${subtopic.summary} ${subtopic.points.join(' ')}`.toLocaleLowerCase();
        const subScore = [...terms].reduce((sum, term) => sum + (subHaystack.includes(term) ? 1 : 0), 0);
        if (subScore > 0) {
          mapMatches.push({
            id: subtopic.id,
            title: subtopic.name,
            body: `${subtopic.summary}${subtopic.points.length ? `\n• ${subtopic.points.slice(0, 3).join('\n• ')}` : ''}`,
            score: subScore + 0.5,
          });
        }
      }
      for (const insight of getTopicInsights(structure, topic)) {
        const insHaystack = `${insight.name} ${insight.summary}`.toLocaleLowerCase();
        const insScore = [...terms].reduce((sum, term) => sum + (insHaystack.includes(term) ? 1 : 0), 0);
        if (insScore > 0) {
          mapMatches.push({ id: insight.id, title: insight.name, body: insight.summary, score: insScore });
        }
      }
    }
  }

  mapMatches.sort((a, b) => b.score - a.score);
  const topMapMatches = mapMatches.slice(0, 3);
  const sourceIds = topMapMatches.map((m) => m.id);

  if (chunkMatches.length > 0) {
    return {
      answer: chunkMatches.map((chunk) => chunk.text).join('\n\n---\n\n'),
      chunkIds: chunkMatches.map((chunk) => chunk.id),
      sourceIds,
    };
  }

  if (topMapMatches.length > 0) {
    return {
      answer: topMapMatches.map((match) => `${match.title}\n${match.body}`).join('\n\n---\n\n'),
      chunkIds: [],
      sourceIds,
    };
  }

  return {
    answer: "I couldn't find a close match in this map right now. Try rephrasing around one of your topics.",
    chunkIds: [],
    sourceIds: [],
  };
}

function formatExchangeTime(iso: string): string {
  try {
    const date = new Date(iso);
    return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  } catch {
    return '';
  }
}

export default function ChatPanel({
  structure,
  chunkStore,
  isDemo,
  exchanges,
  activeExchangeId,
  onExchangesChange,
  onActiveExchangeChange,
  onAddInsight,
  onSelectSource,
}: ChatPanelProps) {
  const [view, setView] = useState<DeskView>(() => (activeExchangeId ? 'exchange' : 'compose'));
  const [selectedIntent, setSelectedIntent] = useState<IntentTag | null>(null);
  const [promptInput, setPromptInput] = useState('');
  const [followUpOpen, setFollowUpOpen] = useState(false);
  const [followUpInput, setFollowUpInput] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  const [promptsPopupOpen, setPromptsPopupOpen] = useState(false);
  const [copiedPresetId, setCopiedPresetId] = useState<string | null>(null);

  // Typewriter animation state for the newest assistant turn
  const [typingTurnId, setTypingTurnId] = useState<string | null>(null);
  const [typedLength, setTypedLength] = useState(0);

  const exchangeEndRef = useRef<HTMLDivElement>(null);
  const composeInputRef = useRef<HTMLTextAreaElement>(null);
  const followUpInputRef = useRef<HTMLTextAreaElement>(null);
  const exchangesRef = useRef(exchanges);
  exchangesRef.current = exchanges;

  const activeExchange = useMemo(
    () => exchanges.find((item) => item.id === activeExchangeId) ?? null,
    [exchanges, activeExchangeId]
  );

  useEffect(() => {
    if (activeExchangeId && !activeExchange) {
      onActiveExchangeChange(null);
      setView('compose');
    }
  }, [activeExchange, activeExchangeId, onActiveExchangeChange]);

  const sourceNodes = useMemo(() => new Map(
    structure.topics.flatMap((topic) => [
      [topic.id, topic.name] as const,
      ...topic.subtopics.map((subtopic) => [subtopic.id, subtopic.name] as const),
      ...getTopicInsights(structure, topic).map((insight) => [insight.id, insight.name] as const),
    ])
  ), [structure]);

  // Type out the active turn's answer smoothly and auto-scroll as characters appear
  const typingTurn = useMemo(() => {
    if (!typingTurnId || !activeExchange) return null;
    return activeExchange.turns.find((turn) => turn.id === typingTurnId) ?? null;
  }, [activeExchange, typingTurnId]);

  useEffect(() => {
    if (!typingTurn) return;
    if (typedLength >= typingTurn.answer.length) {
      setTypingTurnId(null);
      return;
    }

    const stepSize = typingTurn.answer.length > 350 ? 4 : 3;
    const timer = window.setTimeout(() => {
      setTypedLength((prev) => Math.min(typingTurn.answer.length, prev + stepSize));
    }, 14);
    return () => window.clearTimeout(timer);
  }, [typedLength, typingTurn]);

  useEffect(() => {
    if (view === 'exchange') {
      exchangeEndRef.current?.scrollIntoView({ behavior: typingTurnId ? 'auto' : 'smooth', block: 'end' });
    }
  }, [view, activeExchange?.turns.length, typedLength, typingTurnId, sending, followUpOpen]);

  useEffect(() => {
    if (followUpOpen) {
      followUpInputRef.current?.focus();
    }
  }, [followUpOpen]);

  const runPrompt = async (rawQuery: string, targetExchangeId: string | null) => {
    const query = rawQuery.trim();
    if (!query || sending) return;

    const existingExchange = targetExchangeId
      ? exchangesRef.current.find((item) => item.id === targetExchangeId) ?? null
      : null;

    const history = existingExchange
      ? existingExchange.turns.flatMap((turn) => [
          { role: 'user' as const, content: turn.prompt },
          { role: 'assistant' as const, content: turn.answer },
        ])
      : [];

    setError('');
    setSending(true);
    setPromptsPopupOpen(false);

    if (targetExchangeId) {
      setFollowUpInput('');
      setFollowUpOpen(false);
    } else {
      setPromptInput('');
    }

    let resolvedPayload: Partial<ChatResponse> | null = null;
    let fallbackResult: { answer: string; chunkIds: string[]; sourceIds: string[] } | null = null;
    let retrievalWarning = '';

    if (isDemo) {
      const demoReply = matchDemoPreset(query);
      if (demoReply) {
        await new Promise((resolve) => window.setTimeout(resolve, 420));
        resolvedPayload = demoReply;
      }
    }

    let retrievedChunks: Chunk[] = [];
    if (!resolvedPayload) {
      const embeddedChunks = chunkStore.chunks.filter((chunk) => chunk.embedding.length > 0);
      if (embeddedChunks.length) {
        try {
          const embedding = await embedText(query);
          retrievedChunks = retrieveTopK(Array.from(embedding), embeddedChunks, 5).map(({ chunk }) => chunk);
        } catch (retrievalError) {
          retrievedChunks = lexicalChunkSearch(query, chunkStore.chunks);
          retrievalWarning = retrievalError instanceof Error
            ? `Semantic search unavailable; using keyword lookup. ${retrievalError.message}`
            : 'Semantic search unavailable; using keyword lookup.';
        }
      } else {
        retrievedChunks = lexicalChunkSearch(query, chunkStore.chunks);
      }

      try {
        const response = await fetch('/api/chat', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            query,
            retrievedChunks: retrievedChunks.map(({ id, text }) => ({ id, text })),
            relevantJsonSlice: buildRelevantJsonSlice(structure, query),
            chatHistory: history.slice(-20),
          }),
        });
        const responseText = await response.text();
        let payload: Partial<ChatResponse> & { error?: string; detail?: string };
        try {
          payload = JSON.parse(responseText) as Partial<ChatResponse> & { error?: string; detail?: string };
        } catch {
          throw new Error(responseText || `Request failed (${response.status}).`);
        }
        if (!response.ok) {
          throw new Error(payload.detail || payload.error || `Request failed (${response.status}).`);
        }
        if (typeof payload.answer !== 'string') {
          throw new Error('Invalid response from Miso service.');
        }
        resolvedPayload = payload;
      } catch (chatError) {
        const message = chatError instanceof Error ? chatError.message : 'Service unavailable.';
        if (!isDemo) setError(message);
        fallbackResult = getLocalAnswer(query, retrievedChunks, structure);
      }
    }

    const now = new Date().toISOString();
    const turnId = crypto.randomUUID();
    let newTurn: ExchangeTurn;

    if (resolvedPayload) {
      const { sourceIds, extraChunkIds } = normalizeSourceIds(resolvedPayload.sourceIds, structure, chunkStore);
      const insightText = resolvedPayload.isInsightWorthy !== false
        && typeof resolvedPayload.insightText === 'string'
        && resolvedPayload.insightText.trim()
        ? resolvedPayload.insightText.trim()
        : null;
      newTurn = {
        id: turnId,
        prompt: query,
        answer: resolvedPayload.answer ?? '',
        sourceIds,
        chunkIds: extraChunkIds,
        asciiDrawing: typeof resolvedPayload.asciiDrawing === 'string' ? resolvedPayload.asciiDrawing : null,
        insightText,
        showVerificationWarning: true,
        warning: retrievalWarning || undefined,
      };
    } else {
      newTurn = {
        id: turnId,
        prompt: query,
        answer: fallbackResult!.answer,
        sourceIds: fallbackResult!.sourceIds,
        chunkIds: fallbackResult!.chunkIds,
        asciiDrawing: null,
        insightText: null,
        lookupMode: true,
        warning: retrievalWarning || undefined,
      };
    }

    if (existingExchange) {
      const updated = exchangesRef.current.map((item) =>
        item.id === existingExchange.id
          ? { ...item, updatedAt: now, turns: [...item.turns, newTurn] }
          : item
      );
      onExchangesChange(updated);
      onActiveExchangeChange(existingExchange.id);
    } else {
      const manualIntent = selectedIntent;
      const computedIntent = manualIntent ?? classifyIntent(query, resolvedPayload ?? undefined);
      const newExchange: Exchange = {
        id: crypto.randomUUID(),
        title: query,
        intent: computedIntent,
        autoClassified: manualIntent === null,
        createdAt: now,
        updatedAt: now,
        turns: [newTurn],
      };
      onExchangesChange([newExchange, ...exchangesRef.current]);
      onActiveExchangeChange(newExchange.id);
      setSelectedIntent(null);
    }

    setTypedLength(0);
    setTypingTurnId(turnId);
    setView('exchange');
    setSending(false);
  };

  const handleInsight = (exchangeId: string, turn: ExchangeTurn, accept: boolean) => {
    let statusLabel: string | undefined;
    if (accept && turn.insightText) {
      const pinnedTo = onAddInsight(turn.insightText, turn.sourceIds);
      statusLabel = pinnedTo ? `✦ Pinned to ${pinnedTo}` : '✦ Pinned to map';
    }
    onExchangesChange(
      exchanges.map((ex) =>
        ex.id === exchangeId
          ? {
              ...ex,
              turns: ex.turns.map((item) =>
                item.id === turn.id
                  ? { ...item, insightHandled: true, insightStatus: statusLabel }
                  : item
              ),
            }
          : ex
      )
    );
  };

  const handleCopyPrompt = async (presetId: string, prompt: string) => {
    try {
      await navigator.clipboard.writeText(prompt);
      setCopiedPresetId(presetId);
      window.setTimeout(() => {
        setCopiedPresetId((current) => (current === presetId ? null : current));
      }, 1500);
    } catch {
      // Clipboard blocked; leave prompt visible for manual copy
    }
  };

  const openNewDesk = () => {
    setTypingTurnId(null);
    setFollowUpOpen(false);
    setFollowUpInput('');
    setError('');
    onActiveExchangeChange(null);
    setView('compose');
    window.setTimeout(() => composeInputRef.current?.focus(), 40);
  };

  const openExchange = (exchangeId: string) => {
    setTypingTurnId(null);
    setFollowUpOpen(false);
    setFollowUpInput('');
    setError('');
    onActiveExchangeChange(exchangeId);
    setView('exchange');
  };

  const deleteExchange = (exchangeId: string) => {
    const remaining = exchanges.filter((item) => item.id !== exchangeId);
    onExchangesChange(remaining);
    if (activeExchangeId === exchangeId) {
      onActiveExchangeChange(null);
      setView(remaining.length ? 'exchanges' : 'compose');
    }
  };

  const catMood = sending
    ? 'ears perked · sniffing notes'
    : typingTurnId
      ? 'scribing field note…'
      : 'curled up & ready';

  return (
    <section className="miso-desk" aria-label="Ask Miso">
      <header className="miso-desk__header">
        <div className="miso-desk__identity">
          <pre className={`miso-desk__mascot ${sending ? 'miso-desk__mascot--alert' : ''}`} aria-hidden="true">
            {sending ? '/ᐠ｡ꞈ｡ᐟ\\ ?' : '/ᐠ｡ꞈ｡ᐟ\\'}
          </pre>
          <div>
            <span className="terminal-label">MAP COMPANION</span>
            <h2>Miso <span>· {catMood}</span></h2>
          </div>
        </div>
        <div className="miso-desk__header-actions">
          {isDemo && (
            <div className="miso-desk__preset-anchor">
              <button
                type="button"
                className={`miso-desk__arrow-btn ${promptsPopupOpen ? 'miso-desk__arrow-btn--open' : ''}`}
                aria-label="Toggle prompt presets"
                aria-expanded={promptsPopupOpen}
                title="Prompt presets"
                onClick={() => setPromptsPopupOpen((open) => !open)}
              >
                <svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d={promptsPopupOpen ? 'M4 10l4-4 4 4' : 'M4 6l4 4 4-4'} />
                </svg>
              </button>
              {promptsPopupOpen && (
                <div className="miso-desk__preset-popup" role="dialog" aria-label="Prompts ready to copy">
                  <div className="miso-desk__preset-popup-head">
                    <span className="terminal-label">PROMPTS &amp; EXPECTED OUTPUT</span>
                    <button
                      type="button"
                      className="miso-desk__preset-close"
                      aria-label="Close prompt presets"
                      onClick={() => setPromptsPopupOpen(false)}
                    >
                      ×
                    </button>
                  </div>
                  <div className="miso-desk__preset-list">
                    {DEMO_PROMPT_PRESETS.map((preset) => (
                      <div key={preset.id} className="miso-desk__preset-card">
                        <div className="miso-desk__preset-top">
                          <span className="miso-desk__preset-badge">
                            <IntentIcon intent={preset.intent} />
                            <span>{preset.label}</span>
                          </span>
                          <button
                            type="button"
                            className="miso-desk__copy-btn"
                            onClick={() => void handleCopyPrompt(preset.id, preset.prompt)}
                          >
                            {copiedPresetId === preset.id ? 'Copied!' : 'Copy'}
                          </button>
                        </div>
                        <p className="miso-desk__preset-prompt">{preset.prompt}</p>
                        <p className="miso-desk__preset-expected">
                          <strong>Expected:</strong> {preset.expectedOutput}
                        </p>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      </header>

      {error && <div className="cat-chat__error" role="alert">Miso hit a snag: {error}</div>}

      {/* ---- View 1: Centered Prompt Desk ---- */}
      {view === 'compose' && (
        <div className="miso-desk__stage">
          <div className="miso-desk__exchanges-bar">
            <button
              type="button"
              className="miso-desk__exchanges-btn"
              onClick={() => setView('exchanges')}
            >
              <span>Exchanges</span>
              <span className="miso-desk__exchanges-count">{exchanges.length}</span>
            </button>
          </div>

          <div className="miso-desk__center-card">
            <div className="miso-desk__cat-stage" aria-hidden="true">
              <pre className="miso-desk__cat-art">{sending ? ' /\\_/\\\n( o.o ) ?\n > ^ <' : ' /\\_/\\\n( ｡ꞈ｡ )\n > ^ <'}</pre>
              <span className="miso-desk__cat-whisker">whiskers tuned to your map</span>
            </div>

            <div className="miso-desk__intent-row" role="group" aria-label="Optional mode tag">
              {INTENT_OPTIONS.map((option) => {
                const active = selectedIntent === option.id;
                return (
                  <button
                    type="button"
                    key={option.id}
                    className={`miso-desk__intent-pill ${active ? 'miso-desk__intent-pill--active' : ''}`}
                    aria-pressed={active}
                    title={option.hint}
                    onClick={() => setSelectedIntent((current) => (current === option.id ? null : option.id))}
                  >
                    <IntentIcon intent={option.id} />
                    <span>{option.label}</span>
                  </button>
                );
              })}
            </div>

            <div className="miso-desk__prompt-box">
              <label className="sr-only" htmlFor="miso-compose-input">Ask Miso about your map</label>
              <textarea
                ref={composeInputRef}
                id="miso-compose-input"
                value={promptInput}
                onChange={(event) => setPromptInput(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' && !event.shiftKey) {
                    event.preventDefault();
                    void runPrompt(promptInput, null);
                  }
                }}
                placeholder="Type what you need or want to ask Miso…"
                rows={4}
                disabled={sending}
              />
              <div className="miso-desk__prompt-meta">
                <span>{sending ? 'Miso is sniffing through your map…' : 'Enter to submit · Shift + Enter for new line'}</span>
                <span>{selectedIntent ? `Tag: ${selectedIntent}` : 'Auto-tag'}</span>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ---- View 2: Past Exchanges Browser ---- */}
      {view === 'exchanges' && (
        <div className="miso-desk__exchanges-view">
          <div className="miso-desk__subbar">
            <button type="button" className="miso-desk__nav-btn" onClick={openNewDesk}>
              ← New Prompt
            </button>
            <span className="terminal-label">{exchanges.length} SAVED EXCHANGES</span>
          </div>

          <div className="miso-desk__exchanges-list">
            {exchanges.length === 0 ? (
              <div className="miso-desk__empty">
                <pre aria-hidden="true">ᓚᘏᗢ</pre>
                <p>No past exchanges yet. Start a prompt on Miso’s desk and it will stay saved here.</p>
                <button type="button" className="miso-desk__followup-btn" onClick={openNewDesk}>
                  Start First Exchange
                </button>
              </div>
            ) : (
              exchanges.map((item) => (
                <div key={item.id} className="miso-desk__exchange-item">
                  <button
                    type="button"
                    className="miso-desk__exchange-open"
                    onClick={() => openExchange(item.id)}
                  >
                    <div className="miso-desk__exchange-meta">
                      <span className="miso-desk__intent-badge">
                        <IntentIcon intent={item.intent} />
                        <span>{item.intent}</span>
                      </span>
                      <span>{item.turns.length} {item.turns.length === 1 ? 'turn' : 'turns'} · {formatExchangeTime(item.updatedAt)}</span>
                    </div>
                    <strong className="miso-desk__exchange-title">{item.title}</strong>
                  </button>
                  <button
                    type="button"
                    className="miso-desk__exchange-delete"
                    aria-label={`Delete exchange: ${item.title}`}
                    onClick={() => deleteExchange(item.id)}
                  >
                    ×
                  </button>
                </div>
              ))
            )}
          </div>
        </div>
      )}

      {/* ---- View 3: Active Exchange Response & Follow-Up Thread ---- */}
      {view === 'exchange' && activeExchange && (
        <div className="miso-desk__exchange-view">
          <div className="miso-desk__subbar">
            <div className="miso-desk__subbar-left">
              <button type="button" className="miso-desk__nav-btn" onClick={openNewDesk}>
                ← New Prompt
              </button>
              <button type="button" className="miso-desk__nav-btn" onClick={() => setView('exchanges')}>
                Exchanges ({exchanges.length})
              </button>
            </div>
            <span className="miso-desk__intent-badge" title={activeExchange.autoClassified ? 'Auto-classified from prompt' : 'Manually tagged'}>
              <IntentIcon intent={activeExchange.intent} />
              <span>{activeExchange.intent}</span>
              {activeExchange.autoClassified && <small>auto</small>}
            </span>
          </div>

          <div className="miso-desk__thread" aria-live="polite">
            {activeExchange.turns.map((turn) => {
              const isTypingThisTurn = typingTurnId === turn.id;
              const displayedAnswer = isTypingThisTurn ? turn.answer.slice(0, typedLength) : turn.answer;
              const typingComplete = !isTypingThisTurn;

              return (
                <div key={turn.id} className="miso-desk__turn">
                  <div className="miso-desk__ask-card">
                    <span className="terminal-label">YOU ASKED</span>
                    <p>{turn.prompt}</p>
                  </div>

                  <article className="miso-desk__reply-card">
                    <div className="miso-desk__reply-head">
                      <span aria-hidden="true">ᓚᘏᗢ</span>
                      <span className="terminal-label">{turn.lookupMode ? 'MISO · MAP LOOKUP' : 'MISO’S FIELD NOTE'}</span>
                    </div>

                    <p className="cat-chat__answer">
                      {displayedAnswer}
                      {isTypingThisTurn && <span className="miso-desk__type-cursor" aria-hidden="true">▋</span>}
                    </p>

                    {typingComplete && (
                      <>
                        {turn.warning && <p className="cat-chat__notice">{turn.warning}</p>}

                        {turn.sourceIds.length > 0 && (
                          <div className="cat-chat__sources" aria-label="Answer sources">
                            {turn.sourceIds.map((sourceId) => (
                              <button
                                type="button"
                                key={sourceId}
                                className="cat-chat__source"
                                onClick={() => onSelectSource(sourceId)}
                              >
                                ↗ {sourceNodes.get(sourceId) ?? findSourceLabel(structure, sourceId)}
                              </button>
                            ))}
                          </div>
                        )}

                        {turn.chunkIds.length > 0 && (
                          <div className="cat-chat__sources" aria-label="Matching source material">
                            {turn.chunkIds.map((chunkId) => {
                              const chunk = chunkStore.chunks.find((item) => item.id === chunkId);
                              return <span className="cat-chat__source cat-chat__source--static" key={chunkId}>▤ {chunk?.docId ?? 'source note'}</span>;
                            })}
                          </div>
                        )}

                        {turn.asciiDrawing && (
                          <figure className="cat-chat__drawing">
                            <figcaption>✦ MISO SKETCHED THIS FOR YOU</figcaption>
                            <pre>{turn.asciiDrawing}</pre>
                          </figure>
                        )}

                        {turn.insightText && !turn.insightHandled && (
                          <div className="cat-chat__insight">
                            <span>✦ A thought worth keeping</span>
                            <p>{turn.insightText}</p>
                            <div>
                              <button type="button" onClick={() => handleInsight(activeExchange.id, turn, true)}>Pin to map</button>
                              <button type="button" onClick={() => handleInsight(activeExchange.id, turn, false)}>Let it go</button>
                            </div>
                          </div>
                        )}

                        {turn.insightStatus && (
                          <p className="cat-chat__insight-pinned">{turn.insightStatus}</p>
                        )}

                        {!turn.lookupMode && turn.showVerificationWarning && turn.sourceIds.length === 0 && (
                          <p className="cat-chat__unverified">⚠ Miso couldn’t verify this against a source node.</p>
                        )}
                      </>
                    )}
                  </article>
                </div>
              );
            })}

            {sending && (
              <div className="cat-chat__thinking" role="status">
                <span aria-hidden="true">ᓚᘏᗢ</span>
                <span>Miso is sniffing through the notes…</span>
                <i />
              </div>
            )}

            {!sending && !typingTurnId && (
              <div className="miso-desk__followup-area">
                {followUpOpen ? (
                  <div className="miso-desk__prompt-box miso-desk__prompt-box--followup">
                    <label className="sr-only" htmlFor="miso-followup-input">Ask a follow-up in this exchange</label>
                    <textarea
                      ref={followUpInputRef}
                      id="miso-followup-input"
                      value={followUpInput}
                      onChange={(event) => setFollowUpInput(event.target.value)}
                      onKeyDown={(event) => {
                        if (event.key === 'Enter' && !event.shiftKey) {
                          event.preventDefault();
                          void runPrompt(followUpInput, activeExchange.id);
                        } else if (event.key === 'Escape') {
                          setFollowUpOpen(false);
                        }
                      }}
                      placeholder="Ask a follow-up to continue this exchange…"
                      rows={3}
                    />
                    <div className="miso-desk__prompt-meta">
                      <span>Enter to send · Esc to cancel</span>
                      <button type="button" className="miso-desk__cancel-btn" onClick={() => setFollowUpOpen(false)}>
                        Cancel
                      </button>
                    </div>
                  </div>
                ) : (
                  <button
                    type="button"
                    className="miso-desk__followup-btn"
                    onClick={() => setFollowUpOpen(true)}
                  >
                    <span>Ask Follow-Up</span>
                    <span aria-hidden="true">↵</span>
                  </button>
                )}
              </div>
            )}

            <div ref={exchangeEndRef} />
          </div>
        </div>
      )}
    </section>
  );
}
