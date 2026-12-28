'use strict';

const STAGES = ['Ready', 'Working', 'Ready for check', 'Checking', 'Changes requested', 'Passed'];
const stageName = (value) => (value === 'Passed' ? 'Completed' : value);
const archivedLanes = new Set(['Passed']);
function lastCheck(card) {
  if (!card.review_state) return 'No board review';
  return (
    'Last check · ' +
    (card.review_profile === 'general' ? 'General' : card.review_profile) +
    ' · ' +
    card.review_state.replaceAll('_', ' ') +
    (card.review_recorded_state ? ' · criterion-only scores excluded' : '')
  );
}
function completionDate(value) {
  if (!value) return 'Date unrecorded';
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
  return dateFormat.format(new Date(value));
}
const PAGE_SIZE = 30;
const byId = (id) => document.getElementById(id);
const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
const viewFilters = {
  board: { query: '', feature: '', owner: '' },
  archive: { query: '', feature: '', owner: '' },
};
let view = 'board';
let snapshot = null;
let archivePage = 0;
let detail = null;
let action = null;
let dragged = null;
let toastTimer;
let hookReport = '';
const undoing = new Set();
let cardsById = new Map();
let phaseSessions = new Map();
let itemSessions = new Map();
const cardById = (id) => cardsById.get(id);

function element(tag, className, content) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (content != null) node.textContent = content;
  return node;
}

function instructionText(text, label) {
  const node = element('pre', 'instruction-text', text);
  node.tabIndex = 0;
  node.setAttribute('role', 'region');
  node.setAttribute('aria-label', label);
  return node;
}

function button(label, handler, className) {
  const node = element('button', className, label);
  node.type = 'button';
  node.addEventListener('click', handler);
  return node;
}

function display(value, fallback = 'Unknown') {
  if (value == null || value === '') return fallback;
  if (Array.isArray(value)) return value.map((item) => display(item)).join('\n') || fallback;
  return typeof value === 'object' ? JSON.stringify(value) : String(value);
}

function timeStamp(value) {
  // SQLite stores Unix seconds, including the fractional part.
  const date = new Date(typeof value === 'number' ? value * 1000 : value);
  if (value == null || !Number.isFinite(date.getTime()))
    return element('span', 'meta', 'Unknown time');
  const time = element('time', 'meta', dateFormat.format(date));
  time.dateTime = date.toISOString();
  time.title = date.toString();
  return time;
}

function quantity(n, noun) {
  return n.toLocaleString() + ' ' + noun + (n === 1 ? '' : 's');
}

function message(id, text) {
  const node = byId(id);
  node.textContent = text;
  node.hidden = !text;
}

function announce(text) {
  byId('announcement').textContent = text;
  message('toast', text);
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => message('toast', ''), 4500);
}

function focusByKey(container, key) {
  if (!key) return false;
  for (const node of container.querySelectorAll('[data-focus]')) {
    if (node.dataset.focus === key && !node.disabled && node.getClientRects().length) {
      node.focus({ preventScroll: true });
      return true;
    }
  }
  return false;
}

function restoreFocus(opener, key, container = document) {
  if (opener?.isConnected && !opener.disabled && opener.getClientRects().length) {
    opener.focus({ preventScroll: true });
  } else if (!focusByKey(container, key)) {
    const fallback = byId('detail-dialog').open
      ? byId('detail-title')
      : document.querySelector('[aria-current="page"]');
    fallback.focus({ preventScroll: true });
  }
}

// A service override is explicit and local at both ends. Never derive a write
// destination from board data, references, storage, or a discovered port.
function loopback(url) {
  return (
    ['http:', 'https:'].includes(url.protocol) &&
    ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
  );
}

function serviceOrigin(value) {
  if (!loopback(location)) throw new Error('Open the page on a loopback Live Server address.');
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error('Enter a complete loopback service origin with its port.');
  }
  if (
    !loopback(url) ||
    url.username ||
    url.password ||
    url.pathname !== '/' ||
    url.search ||
    url.hash
  ) {
    throw new Error('Use only a loopback HTTP or HTTPS origin, including the service port.');
  }
  return url.origin;
}

const pageUrl = new URL(location.href);
let initialCard = pageUrl.searchParams.get('card');
const hasOverride = pageUrl.searchParams.has('api');
let apiBase;
let configError = '';
try {
  if (!['https:', 'http:'].includes(location.protocol))
    throw new Error('Open the board through its service or VS Code Live Server.');
  apiBase = hasOverride ? serviceOrigin(pageUrl.searchParams.get('api')) : location.origin;
} catch (error) {
  configError = error.message;
}

async function api(path, options = {}) {
  if (!apiBase) throw new Error(configError);
  let response;
  try {
    response = await fetch(apiBase + '/api/' + path, {
      cache: 'no-store',
      credentials: 'same-origin',
      redirect: 'error',
      signal: AbortSignal.timeout(25000),
      ...options,
    });
  } catch (error) {
    if (error.name === 'TimeoutError') throw new Error('The service took too long to respond.');
    throw new Error('Could not reach the board service. Check the address and the allowed origin.');
  }
  let data;
  try {
    data = await response.json();
  } catch {
    throw new Error(
      'This address did not return board data. Check the service origin in connection settings.',
    );
  }
  if (!response.ok) {
    const error = new Error(display(data?.error, 'Service returned HTTP ' + response.status + '.'));
    error.status = response.status;
    throw error;
  }
  return data;
}

async function post(actionName, payload) {
  const { token } = await api('token');
  if (typeof token !== 'string' || !token)
    throw new Error('The service did not issue a board token.');
  return api(actionName, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Board-Token': token },
    body: JSON.stringify(payload),
  });
}

let stream = null;
let streamLive = false;
let streamFailed = false;
let readError = '';
let refreshTask = null;
let refreshAgain = false;
let suspended = false;
let heartbeat;
let lastPoll = 0;

function connectionStatus() {
  const error = configError || readError;
  const label = error
    ? 'Disconnected'
    : streamLive
      ? 'Live sync'
      : streamFailed
        ? 'Reconnecting'
        : 'Connecting';
  if (byId('sync-label').textContent !== label) byId('sync-label').textContent = label;
  byId('signal').dataset.state = error ? 'offline' : streamLive ? 'live' : 'waiting';
  const warning =
    error ||
    snapshot?.error ||
    (snapshot && streamFailed
      ? 'Reconnecting to live updates. Checking for changes periodically.'
      : '');
  byId('warning-text').textContent =
    warning + (error && snapshot ? ' Showing the last received board.' : '');
  byId('connection-warning').hidden = !warning;
  byId('connection-state').textContent =
    label + (apiBase ? ' · ' + apiBase : '') + (error ? '. ' + error : '');
}

function closeStream() {
  stream?.close();
  stream = null;
  streamLive = false;
}

function attachStream() {
  if (!window.EventSource) {
    streamFailed = true;
    return;
  }
  if (stream || suspended) return;
  const source = new EventSource(apiBase + '/api/events');
  stream = source;
  source.onopen = () => {
    if (source !== stream) return;
    streamLive = true;
    streamFailed = false;
    connectionStatus();
    refresh(); // Catch up across the interval between the snapshot and subscription.
  };
  source.onmessage = (event) => {
    if (source !== stream) return;
    try {
      if (JSON.parse(event.data).revision !== snapshot?.revision) refresh();
    } catch {
      refresh();
    }
  };
  source.onerror = () => {
    if (source !== stream) return;
    streamLive = false;
    streamFailed = true;
    if (source.readyState === EventSource.CLOSED) closeStream();
    connectionStatus();
  };
}

async function readBoard() {
  const next = await api('board');
  if (
    !Array.isArray(next.cards) ||
    !Array.isArray(next.sessions) ||
    !Array.isArray(next.providers) ||
    !Array.isArray(next.profiles)
  ) {
    throw new Error('The service returned an incomplete board.');
  }
  if (suspended) return;
  const changed =
    !snapshot ||
    next.revision !== snapshot.revision ||
    next.ready !== snapshot.ready ||
    JSON.stringify(next.adr_catalog) !== JSON.stringify(snapshot.adr_catalog) ||
    JSON.stringify(next.sessions) !== JSON.stringify(snapshot.sessions) ||
    JSON.stringify(next.providers) !== JSON.stringify(snapshot.providers);
  snapshot = next;
  cardsById = new Map(next.cards.map((card) => [card.id, card]));
  phaseSessions = new Map(
    (next.adr_catalog || []).flatMap((entry) => entry.phases.map((p) => [p.id, entry])),
  );
  itemSessions = new Map(
    (next.adr_catalog || []).flatMap((entry) =>
      (entry.items || entry.phases).map((item) => [item.id, entry]),
    ),
  );
  readError = '';
  if (changed && !dragged) renderWorkspace();
  attachStream();
  if (initialCard) {
    if (!next.ready) return;
    const found = next.cards.some((card) => card.id === initialCard);
    initialCard = null;
    if (!found) {
      byId('detail-dialog').close();
      announce('This card is no longer on the board.');
      return;
    }
  }
  if (detail) await loadDetail(detail);
}

function refresh() {
  if (configError || suspended) return Promise.resolve();
  refreshAgain = true;
  if (!refreshTask) {
    refreshTask = (async () => {
      while (refreshAgain && !suspended) {
        refreshAgain = false;
        try {
          await readBoard();
        } catch (error) {
          readError = error.message;
          if (!snapshot) byId('view-summary').textContent = 'Waiting for board data';
          if (initialCard && detail) byId('detail-body').textContent = error.message;
        }
        connectionStatus();
      }
    })().finally(() => {
      refreshTask = null;
    });
  }
  return refreshTask;
}

function reconnect() {
  closeStream();
  connectionStatus();
  refresh();
}

function resume() {
  suspended = false;
  clearInterval(heartbeat);
  heartbeat = setInterval(() => {
    // Also picks up presence expiry and adapter availability without a revision bump.
    if (!document.hidden && (view === 'sessions' || Date.now() - lastPoll >= 30000)) {
      lastPoll = Date.now();
      refresh();
    }
  }, 5000);
  reconnect();
}

function selectOptions(select, values, prompt, current) {
  const options = [new Option(prompt, ''), ...values.map((value) => new Option(value, value))];
  select.replaceChildren(...options);
  select.value = values.includes(current) ? current : '';
  return select.value;
}

function setView(next) {
  view = next;
  const url = new URL(location.href);
  if (view === 'board') url.searchParams.delete('view');
  else url.searchParams.set('view', view);
  history.replaceState(null, '', url);
  for (const tab of document.querySelectorAll('[data-view]')) {
    if (tab.dataset.view === view) tab.setAttribute('aria-current', 'page');
    else tab.removeAttribute('aria-current');
  }
  for (const name of ['board', 'archive', 'sessions', 'settings'])
    byId(name).hidden = name !== view;
  const isCards = view === 'board' || view === 'archive';
  byId('filters').hidden = !isCards;
  byId('new-card').hidden = view !== 'board';
  byId('view-title').textContent = {
    board: 'Work queue',
    archive: 'Archive',
    sessions: 'Agent activity',
    settings: 'Board settings',
  }[view];
  if (isCards) {
    const label = view === 'archive' ? 'Search archived cards' : 'Search board cards';
    byId('search-label').textContent = label;
    byId('search').placeholder = label;
    byId('search').value = viewFilters[view].query;
  }
  if (snapshot) renderWorkspace();
}

function renderWorkspace() {
  const focused = document.activeElement;
  const key = byId('workspace').contains(focused) ? focused.dataset.focus : '';
  const tiles = snapshot.cards.filter((card) => !card.group_id && !card.group?.hidden);
  const visible = tiles.filter((card) => !card.archived || archivedLanes.has(card.stage));
  byId('board-count').textContent = visible.length.toLocaleString();
  byId('session-count').textContent =
    snapshot.sessions.filter((s) => ['active', 'recent activity'].includes(s.state)).length +
    snapshot.jobs.length;
  byId('repo').textContent = display(snapshot.repo, 'Repository workspace');
  byId('repo').title = snapshot.root || '';
  byId('revision').textContent = 'Revision ' + display(snapshot.revision);
  byId('new-card').disabled = false;
  byId('stage-jump').hidden = view !== 'board';
  if (view === 'sessions') {
    renderSessions();
  } else if (view === 'settings') {
    renderSettings();
  } else {
    const cards =
      view === 'board'
        ? tiles
        : snapshot.cards.filter((card) => card.archived && !card.group?.hidden);
    const filters = viewFilters[view];
    for (const field of ['feature', 'owner']) {
      const values = [
        ...new Set(
          cards.map((card) => card[field === 'owner' ? 'responsible' : field]).filter(Boolean),
        ),
      ].sort((a, b) => a.localeCompare(b));
      filters[field] = selectOptions(byId(field), values, 'All ' + field + 's', filters[field]);
    }
    const query = filters.query.trim().toLocaleLowerCase();
    const filtering = Boolean(query || filters.feature || filters.owner);
    byId('clear-filters').hidden = !filtering;
    const matches = cards.filter((card) => {
      if (
        (filters.feature && filters.feature !== card.feature) ||
        (filters.owner && filters.owner !== card.responsible)
      )
        return false;
      return (
        !query ||
        [
          card.id,
          card.title,
          card.description,
          card.feature,
          stageName(card.stage),
          card.author,
          card.owner,
          card.responsible,
          ...(card.group?.members || []).flatMap((id) => [id, cardById(id)?.title]),
        ].some((value) =>
          String(value ?? '')
            .toLocaleLowerCase()
            .includes(query),
        )
      );
    });
    const shown = matches.filter(
      (c) => view === 'archive' || !c.archived || archivedLanes.has(c.stage),
    ).length;
    const summary = filtering
      ? shown.toLocaleString() + ' of ' + quantity(cards.length, 'card')
      : quantity(shown, 'card');
    byId('view-summary').textContent =
      snapshot.ready === false ? summary + ' · Indexing repository...' : summary;
    if (view === 'board') renderLanes(matches, filtering);
    else renderArchive(matches);
  }
  if (key && !focused.isConnected) restoreFocus(null, key, byId(view));
}

function cardButton(card, className) {
  const opener = button('', () => openDetail(card.id, opener), className);
  opener.dataset.focus = 'card-' + card.id;
  opener.setAttribute('aria-haspopup', 'dialog');
  const identifier = element('span', 'identifier', card.id);
  identifier.title = card.id;
  if (className === 'archive-row') opener.append(identifier);
  opener.title = card.id;
  opener.append(element('strong', 'card-title', card.title));
  return opener;
}

function groupStages(card) {
  const counts = new Map();
  for (const id of card.group.members) {
    const stage = stageName(cardById(id)?.stage || 'Unavailable');
    counts.set(stage, (counts.get(stage) || 0) + 1);
  }
  return [...counts].map(([stage, count]) => count + ' ' + stage).join(' · ');
}

function lastMemberCompletion(card) {
  let latest = null;
  for (const id of card.group.members) {
    const member = cardById(id);
    const value = member?.completed_at;
    if (member?.stage !== 'Passed' || !value || !Number.isFinite(Date.parse(value))) return null;
    if (!latest || Date.parse(value) > Date.parse(latest)) latest = value;
  }
  return latest;
}

function groupAttribution(card) {
  const members = card.group.members.map(cardById);
  const shared = (read) => {
    const first = read(members[0]);
    return first && members.every((member) => read(member) === first) ? first : 'See members';
  };
  const known = (name) => name && !/^(unknown|unassigned|workboard)$/i.test(name.trim());
  const fields = [
    [
      'Author',
      shared(
        (member) =>
          known(member?.author) &&
          member.author_kind !== 'Unknown' &&
          member.author_kind === members[0]?.author_kind &&
          member.author,
      ),
    ],
    ['Human owner', shared((member) => known(member?.responsible) && member.responsible)],
  ];
  if (card.stage === 'Passed') {
    const latest = lastMemberCompletion(card);
    fields.push(['Latest completion', latest ? completionDate(latest) : 'See member dates']);
  }
  return fields;
}

function tileScopeAction(card) {
  if (!card.group && !itemSessions.has(card.id)) return null;
  const control = button(
    card.group ? 'Change group' : phaseSessions.has(card.id) ? 'Group phases' : 'Group session',
    () => openAction('group', card, control),
    'tile-scope',
  );
  control.dataset.focus = 'group-' + card.id;
  control.setAttribute('aria-haspopup', 'dialog');
  if (card.group) {
    const undo = button('Undo group', () => undoGroup(card, undo), 'tile-scope');
    undo.dataset.focus = 'undo-' + card.id;
    undo.disabled = undoing.has(card.id);
    if (
      card.group.operation === 'session' &&
      !snapshot.adr_catalog?.some(
        (entry) => entry.session === card.group.session && entry.phases.length >= 2,
      )
    )
      return undo;
    const actions = element('div', 'group-controls');
    actions.append(control, undo);
    return actions;
  }
  return control;
}

async function undoGroup(card, control) {
  if (undoing.has(card.id)) return;
  undoing.add(card.id);
  control.disabled = true;
  try {
    await post('scope', {
      operation: 'unbundle',
      id: card.id,
      version: card.version,
      request_id: crypto.randomUUID(),
    });
    if (detail?.id === card.id) byId('detail-dialog').close();
    announce('Group removed. Previous grouping restored.');
    await refresh();
    if (!document.querySelector('dialog[open]')) {
      const first = card.group.members.find((id) =>
        focusByKey(document, 'card-' + (cardById(id)?.group_id || id)),
      );
      if (!first) byId('new-card').focus();
    }
  } catch (error) {
    announce(error.message);
    if (error.status === 409) await refresh();
  } finally {
    undoing.delete(card.id);
    control.disabled = false;
    for (const item of document.querySelectorAll('[data-focus]')) {
      if (item.dataset.focus === 'undo-' + card.id) item.disabled = false;
    }
  }
}

function memberLink(id) {
  const card = cardById(id);
  if (!card) return element('span', 'muted', id + ' · unavailable');
  const link = element('a', '', card.title);
  const url = new URL(location.href);
  url.searchParams.set('card', id);
  link.href = url.href;
  link.dataset.focus = 'linked-' + id;
  link.onclick = (event) => {
    if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    openDetail(id, detail?.opener || link);
  };
  const row = element('span', 'scope-member');
  row.append(
    link,
    element('span', 'meta', stageName(card.stage) + (card.archived ? ' · Archived' : '')),
  );
  return row;
}

function memberSection(title, ids) {
  const block = section(title);
  const list = element('ul', 'scope-members');
  for (const id of ids) {
    const item = element('li');
    item.append(memberLink(id));
    list.append(item);
  }
  block.append(list);
  return block;
}

function relatedTasks(card) {
  const session =
    card.group?.operation === 'session'
      ? card.group.session
      : card.adr_scope?.kind === 'session'
        ? card.adr_scope.session
        : '';
  if (!session && !card.group && !phaseSessions.has(card.id)) return [];
  const phases = new Set(card.group ? card.group.members : [card.id]);
  return snapshot.cards.filter(
    (task) =>
      task.id.startsWith('task-') &&
      !phases.has(task.id) &&
      ((session && task.adr_scope?.session === session) || phases.has(task.adr_scope?.parent_id)),
  );
}

function tile(card) {
  const wrapper = element('article', 'card-tile');
  wrapper.draggable = !card.group && !card.archived && card.stage !== 'Checking';
  wrapper.dataset.card = card.id;
  const opener = cardButton(card, 'card-button');
  const metadata = element('span', 'card-meta');
  if (card.feature) metadata.append(element('span', 'feature', card.feature));
  const field = (name, value) => {
    const line = element('span', 'tile-field');
    line.append(element('span', 'tile-caption', name), element('span', 'tile-value', value));
    metadata.append(line);
  };
  if (card.group) {
    field(
      card.group.operation === 'session' ? 'Whole session' : 'Phase bundle',
      quantity(card.group.members.length, card.group.operation === 'session' ? 'item' : 'phase'),
    );
    field('Member stages', groupStages(card));
    for (const [name, value] of groupAttribution(card)) field(name, value);
  } else {
    field(
      'Author',
      card.author + (card.author_kind !== 'Unknown' ? ' (' + card.author_kind + ')' : ''),
    );
    field('Human owner', card.responsible || 'Unassigned');
    if (card.owner) field('Claimed by', card.owner);
    if (card.stage === 'Passed') field('Completed', completionDate(card.completed_at));
    field('Review', lastCheck(card));
  }
  if (card.archived) metadata.append(badge('Archived'));
  opener.append(metadata);
  wrapper.append(opener);
  const scopeButton = tileScopeAction(card);
  if (scopeButton) wrapper.append(scopeButton);
  if (!card.group && card.stage !== 'Checking')
    wrapper.append(
      button(
        card.archived ? 'Unarchive' : 'Archive',
        (event) => openAction('archive', card, event.currentTarget),
        'tile-archive',
      ),
    );
  return wrapper;
}

function renderLanes(cards, filtering) {
  const board = byId('board');
  const offsets = [...board.querySelectorAll('.card-stack')].map((stack) => stack.scrollTop);
  const lanes = STAGES.map((stage, index) => {
    const column = cards.filter((card) => card.stage === stage);
    const matches = column.filter((card) => !card.archived || archivedLanes.has(stage));
    if (stage === 'Passed') {
      const date = (card) => (card.group ? lastMemberCompletion(card) : card.completed_at) || '';
      matches.sort((a, b) => date(b).localeCompare(date(a)));
    }
    const lane = element('section', 'lane');
    lane.dataset.stage = index;
    const heading = element('h2', '', stageName(stage));
    heading.id = 'stage-' + index;
    heading.tabIndex = -1;
    lane.setAttribute('aria-labelledby', heading.id);
    const head = element('div', 'lane-head');
    head.append(heading, element('span', 'count', matches.length));
    const stack = element('div', 'card-stack');
    for (const card of matches) stack.append(tile(card));
    if (!matches.length)
      stack.append(element('p', 'empty-lane', filtering ? 'No matches' : 'No cards'));
    const archiveFilter = element('label', 'lane-filter');
    const toggle = element('input');
    toggle.type = 'checkbox';
    toggle.checked = archivedLanes.has(stage);
    toggle.setAttribute('aria-label', 'Show archived in ' + stageName(stage));
    toggle.onchange = () => {
      if (toggle.checked) archivedLanes.add(stage);
      else archivedLanes.delete(stage);
      try {
        localStorage.setItem('workboard-lanes:' + apiBase, JSON.stringify([...archivedLanes]));
      } catch {}
      renderWorkspace();
      byId('board').querySelectorAll('.lane-filter input')[index].focus();
    };
    archiveFilter.append(toggle, 'Show archived (' + column.filter((c) => c.archived).length + ')');
    lane.append(head, archiveFilter, stack);
    return lane;
  });
  board.replaceChildren(...lanes);
  board.querySelectorAll('.card-stack').forEach((stack, index) => {
    stack.scrollTop = offsets[index] || 0;
  });
}

function renderArchive(cards) {
  const pages = Math.ceil(cards.length / PAGE_SIZE);
  archivePage = Math.max(0, Math.min(archivePage, pages - 1));
  const start = archivePage * PAGE_SIZE;
  const rows = element('div', 'archive-list');
  for (const card of cards.slice(start, start + PAGE_SIZE)) {
    const row = cardButton(card, 'archive-row');
    row.append(element('span', 'meta', card.feature || card.stage), timeStamp(card.updated));
    const control = tileScopeAction(card);
    if (control) {
      const entry = element('div', 'archive-scope-row');
      entry.append(row, control);
      rows.append(entry);
    } else rows.append(row);
  }
  if (!cards.length) rows.append(element('p', 'empty-list', 'No archived cards match this view.'));
  byId('archive').replaceChildren(rows);
  if (pages <= 1) return;
  const pager = element('nav', 'pager');
  pager.setAttribute('aria-label', 'Archive pages');
  const turn = (direction) => {
    archivePage += direction;
    renderArchive(cards);
    byId('archive').querySelector('.archive-row').focus();
  };
  const previous = button('Previous', () => turn(-1));
  const next = button('Next', () => turn(1));
  previous.dataset.focus = 'previous';
  next.dataset.focus = 'next';
  previous.disabled = !archivePage;
  next.disabled = archivePage + 1 >= pages;
  pager.append(
    previous,
    element('span', 'meta', 'Page ' + (archivePage + 1) + ' of ' + pages),
    next,
  );
  byId('archive').append(pager);
}

function facts(entries) {
  const list = element('dl', 'facts');
  for (const [label, value] of entries) {
    const pair = element('div');
    const dd = element('dd', 'prose');
    dd.append(value instanceof Node ? value : display(value));
    pair.append(element('dt', '', label), dd);
    list.append(pair);
  }
  return list;
}

function renderSessions() {
  byId('view-summary').textContent =
    'This repository · ' +
    quantity(snapshot.jobs.length, 'queued or running job') +
    ' · Sessions seen in the last 24 hours';
  const layout = element('div', 'sessions-layout');
  const jobs = section('Reviewer and planner jobs');
  for (const job of snapshot.jobs) {
    const entry = element('article', 'entry');
    entry.append(
      button(cardById(job.card)?.title || job.title, (event) =>
        openDetail(job.card, event.currentTarget),
      ),
      facts([
        ['Provider', job.provider],
        ['Task', job.profile],
        ['State', job.state],
      ]),
    );
    jobs.append(entry);
  }
  if (!snapshot.jobs.length) jobs.append(element('p', 'muted', 'No jobs queued or running.'));
  layout.append(jobs);
  for (const [name, items] of [
    ['Session activity', snapshot.sessions],
    ['Review providers', snapshot.providers],
  ]) {
    const section = element('section');
    section.append(element('h2', '', name));
    const directory = element('div', 'directory');
    for (const item of items) {
      const entry = element('article', 'entry');
      const head = element('div', 'row-head');
      if (items === snapshot.sessions) {
        head.append(
          element(
            'strong',
            '',
            item.parent
              ? 'Subagent · ' + (item.role || item.provider)
              : 'Primary · ' + item.provider,
          ),
          element('span', 'badge', display(item.state)),
        );
        entry.append(
          head,
          element('p', 'identifier', item.id),
          facts([
            ['Provider', item.provider],
            ['Model', item.model || 'Unreported'],
            ...(item.parent ? [['Parent session', item.parent]] : []),
            ['Checkout', item.worktree],
            ['Observed via', item.source],
            ['Last seen', timeStamp(item.seen)],
          ]),
        );
        for (const card of snapshot.cards.filter((c) => c.owner === item.id))
          entry.append(memberLink(card.id));
      } else {
        head.append(
          element('strong', '', item.label || item.id),
          element('span', 'badge', item.available ? 'Available' : 'Unavailable'),
        );
        entry.append(head);
        if (item.reason) entry.append(element('p', 'meta', item.reason));
      }
      directory.append(entry);
    }
    if (!items.length)
      directory.append(
        element(
          'p',
          'empty-list',
          name === 'Session activity' ? 'No sessions reported.' : 'No review providers registered.',
        ),
      );
    section.append(directory);
    layout.append(section);
  }
  byId('sessions').replaceChildren(layout);
}

function renderSettings() {
  byId('view-summary').textContent = 'Settings for ' + snapshot.repo;
  const people = section('Human owners');
  people.append(button('Add person', (event) => openAction('person', null, event.currentTarget)));
  for (const person of snapshot.people) {
    const row = element('div', 'row-head entry');
    row.append(
      element('span', '', person.name + (person.active ? '' : ' · inactive')),
      button('Edit ' + person.name, (event) =>
        openAction('person', null, event.currentTarget, person),
      ),
    );
    people.append(row);
  }
  const defaults = section('New cards');
  const label = element('label', 'filter-label', 'Default human owner ');
  const select = element('select');
  select.add(new Option('Unassigned', ''));
  for (const p of snapshot.people.filter((p) => p.active)) select.add(new Option(p.name, p.name));
  select.value = snapshot.default_human || '';
  select.onchange = async () => {
    try {
      await post('settings', { default_human: select.value });
      await refresh();
    } catch (error) {
      announce(error.message);
    }
  };
  label.append(select);
  defaults.append(label);
  defaults.append(
    button(
      (snapshot.ui_draft_default ? 'Turn off' : 'Turn on') + ' automatic ADR drafts',
      async () => {
        try {
          await post('settings', { draft_default: !snapshot.ui_draft_default });
          await refresh();
        } catch (error) {
          announce(error.message);
        }
      },
    ),
    element(
      'p',
      'muted',
      'New standalone cards start board-only until you turn on local Markdown drafts. You can change the draft choice per card. Selecting a planner uses model tokens.',
    ),
  );
  const reviewer = element('select');
  reviewer.add(new Option('Automatic · Codex first when available', ''));
  for (const p of snapshot.providers)
    reviewer.add(new Option(p.label + (p.available ? '' : ' (unavailable)'), p.id));
  if (snapshot.reviewer && ![...reviewer.options].some((o) => o.value === snapshot.reviewer))
    reviewer.add(new Option(snapshot.reviewer + ' (unavailable)', snapshot.reviewer));
  reviewer.value = snapshot.reviewer || '';
  const preferred = element('label', '', 'Default reviewer');
  preferred.append(reviewer);
  defaults.append(preferred);
  reviewer.onchange = async () => {
    try {
      await post('settings', { reviewer: reviewer.value });
      await refresh();
    } catch (error) {
      announce(error.message);
      reviewer.value = snapshot.reviewer || '';
    }
  };
  const hooks = section('Codex hook trust');
  const output = element('p', 'prose', hookReport);
  output.setAttribute('role', 'status');
  hooks.append(
    button('Check hook status', async (event) => {
      event.currentTarget.disabled = true;
      try {
        const report = await post('hook-status', {});
        hookReport =
          report.groups
            .map((g) => g.count + ' ' + g.state + ' · ' + g.source)
            .concat(report.errors)
            .join('\n') || 'No registered hooks.';
      } catch (error) {
        hookReport = error.message;
      }
      if (view === 'settings') renderSettings();
    }),
    output,
  );
  byId('settings').replaceChildren(people, defaults, hooks);
}

function badge(text, stage) {
  const tag = element('span', 'badge', text);
  if (stage) tag.dataset.stage = STAGES.indexOf(stage);
  return tag;
}

function section(title) {
  const node = element('section', 'detail-section');
  node.append(element('h3', '', title));
  return node;
}

function referenceGroup(kind) {
  switch (kind) {
    case 'chat':
      return 'Chat';
    case 'file':
    case 'dirty':
    case 'plan':
      return 'Files';
    case 'commit':
      return 'Commits';
    case 'remote':
    case 'push':
      return 'Remote and push';
    default:
      return 'Other evidence';
  }
}

function referenceRow(card, ref, index, expanded) {
  const row = element('details', 'ref');
  // The API indexes the original reference array, even after visual grouping.
  const key = JSON.stringify([ref.kind, ref.path, ref.line, ref.sha, ref.label]);
  row.dataset.reference = key;
  const heading = element('summary', '', display(ref.label, ref.kind));
  heading.dataset.focus = 'reference-' + key;
  const locationText = [ref.kind, ref.path && ref.path + (ref.line ? ':' + ref.line : ''), ref.sha]
    .filter(Boolean)
    .join(' · ');
  heading.append(element('span', 'meta', locationText));
  const body = element('div', 'ref-body');
  if (ref.note) body.append(element('p', 'prose', ref.note));
  if (ref.url) body.append(element('p', 'meta', ref.url));
  const preview = element('div');
  preview.setAttribute('aria-live', 'polite');
  body.append(preview);
  row.append(heading, body);
  let loading = false;
  let loaded = false;
  async function load() {
    if (loading || loaded || !row.open) return;
    loading = true;
    preview.textContent = 'Loading reference...';
    try {
      const query = new URLSearchParams({ id: card.id, index });
      const result = await api('reference?' + query);
      if (typeof result.text !== 'string')
        throw new Error('The service returned an invalid reference.');
      const excerpt = element('pre', '', result.text || 'This reference is empty.');
      excerpt.tabIndex = 0;
      excerpt.dataset.focus = 'excerpt-' + key;
      preview.replaceChildren(excerpt);
      loaded = true;
    } catch (error) {
      preview.replaceChildren(
        element('p', 'form-error', error.message),
        button('Retry reference', load),
      );
    } finally {
      loading = false;
    }
  }
  row.addEventListener('toggle', load);
  row.open = expanded.has(key);
  return row;
}

function referenceBank(card, expanded) {
  const bank = section('Reference bank');
  const groups = new Map(
    ['Chat', 'Files', 'Commits', 'Remote and push', 'Other evidence'].map((name) => [name, []]),
  );
  for (const [index, ref] of (card.refs || []).entries())
    groups.get(referenceGroup(ref.kind)).push({ index, ref });
  for (const [name, refs] of groups) {
    if (!refs.length && name === 'Other evidence') continue;
    const group = element('section', 'reference-group');
    group.append(element('h4', '', name));
    for (const { ref, index } of refs) group.append(referenceRow(card, ref, index, expanded));
    if (!refs.length) group.append(element('p', 'muted', 'None recorded.'));
    bank.append(group);
  }
  return bank;
}

function reviewHistory(card, expanded) {
  const history = section('Reviews and metrics');
  const reviews = card.reviews || [];
  if (!reviews.length) history.append(element('p', 'muted', 'No reviews recorded.'));
  for (const review of reviews) {
    const entry = element('article', 'review');
    const head = element('div', 'row-head');
    const profile = snapshot.profiles.find((item) => item.id === review.profile);
    head.append(
      element('h4', '', display(profile?.label || review.profile, 'Review')),
      badge(display(review.state)),
    );
    entry.append(head);
    if (review.stale)
      entry.append(
        element('p', 'form-error', 'Stale review · The checkout has changed since this review.'),
      );
    entry.append(
      facts([
        ['Reviewer', review.provider],
        ['Model', review.model],
        ['Requested', timeStamp(review.created)],
        ['Updated', timeStamp(review.updated)],
        ['Profile version', review.profile_version || 1],
        ['Review ID', review.id],
      ]),
    );
    if (review.profile === 'ideation') {
      entry.append(
        element(
          'p',
          'muted',
          'Ideation scores are judgments by the reviewer. Inspect the citations below.',
        ),
      );
    }
    if (review.summary) entry.append(element('p', 'prose', review.summary));
    if (review.recorded_state) {
      const original = element('details', 'ref');
      original.dataset.reference = 'recorded-review-' + review.id;
      original.open = expanded.has(original.dataset.reference);
      const heading = element(
        'summary',
        '',
        'Originally recorded as ' + review.recorded_state.replaceAll('_', ' '),
      );
      heading.dataset.focus = original.dataset.reference;
      original.append(heading, element('p', 'prose', review.recorded_summary));
      entry.append(original);
    }
    if (!review.metrics?.length) entry.append(element('p', 'muted', 'No metrics reported.'));
    for (const metric of review.metrics || []) {
      const item = element('div', 'metric');
      const line = element('div', 'row-head');
      line.append(
        element('strong', '', metric.name),
        badge(display(metric.status).replaceAll('_', ' ')),
      );
      item.append(
        line,
        facts([
          ['Expected', metric.expected],
          ...(metric.recorded_status
            ? [
                ['Original assessment', metric.recorded_status + ' · ' + metric.recorded_actual],
                ['Criterion cited', metric.recorded_evidence],
              ]
            : [
                ['Actual', metric.actual],
                ['Evidence', display(metric.evidence, 'No evidence supplied.')],
              ]),
        ]),
      );
      entry.append(item);
    }
    history.append(entry);
  }
  return history;
}

function renderDetail(card, tasks) {
  const dialog = byId('detail-dialog');
  const focused = dialog.contains(document.activeElement)
    ? document.activeElement.dataset.focus
    : '';
  const scroll = byId('detail-scroll').scrollTop;
  const expanded = new Set(
    [...dialog.querySelectorAll('details[open]')].map((row) => row.dataset.reference),
  );
  byId('detail-id').textContent = card.id;
  byId('detail-title').textContent = card.title;
  const body = byId('detail-body');
  const status = element('div', 'button-row');
  status.append(badge(stageName(card.stage), card.stage));
  if (card.archived) status.append(badge('Archived'));
  if (card.group) {
    const own = [],
      elsewhere = [];
    for (const id of card.group.members) {
      const parent = cardById(id)?.group_id;
      (parent && parent !== card.id ? elsewhere : own).push(id);
    }
    body.replaceChildren(
      status,
      element('p', 'prose', card.group.session + ' · ' + groupStages(card)),
      facts(groupAttribution(card)),
      memberSection(card.group.operation === 'session' ? 'Member items' : 'Member phases', own),
    );
    if (elsewhere.length) body.append(memberSection('In another group', elsewhere));
    if (tasks.length)
      body.append(
        memberSection(
          'Linked tasks',
          tasks.map((task) => task.id),
        ),
      );
    byId('detail-actions').replaceChildren(tileScopeAction(card));
    if (focused) restoreFocus(null, focused, dialog);
    byId('detail-scroll').scrollTop = scroll;
    return;
  }
  const metadata = [
    ['Feature', card.feature],
    ['Author', card.author + ' · ' + card.author_kind],
    ['Human owner', card.responsible || 'Unassigned'],
    ['Working agent', card.owner || 'Unclaimed'],
    ['Updated', timeStamp(card.updated)],
  ];
  if (card.stage === 'Passed')
    metadata.push(
      ['Completed', completionDate(card.completed_at)],
      ['Completion record', card.completion_basis],
    );
  if (card.adr_state) metadata.push(['ADR draft', card.adr_state]);
  if (card.plan_state) metadata.push(['ADR planner', card.planner + ' · ' + card.plan_state]);
  if (card.plan_note) metadata.push(['Planner details', card.plan_note]);
  if (card.checkout) metadata.push(['Checkout', card.checkout]);
  body.replaceChildren(status, facts(metadata));
  if (tasks.length)
    body.append(
      memberSection(
        'Linked tasks',
        tasks.map((task) => task.id),
      ),
    );
  for (const [heading, id] of [
    ['Phase group', card.group_id],
    ['Parent phase', card.adr_scope?.parent_id],
  ]) {
    if (!id) continue;
    const group = section(heading);
    group.append(memberLink(id));
    body.append(group);
  }
  if (card.description) body.append(element('p', 'prose', card.description));
  const instructions = section('Steering and delivery');
  if (!card.activations?.length)
    instructions.append(
      element(
        'p',
        'muted',
        'No captured instructions for this card. Earlier work keeps its original evidence.',
      ),
    );
  for (const a of card.activations || []) {
    const historical = card.reviews?.find((r) => r.id === a.id && r.recorded_state);
    const entry = element('details', 'ref');
    entry.dataset.reference = 'instruction-' + a.id;
    entry.open = expanded.has(entry.dataset.reference);
    entry.append(
      element(
        'summary',
        '',
        stageName(a.stage) +
          ' · ' +
          (a.target || 'Local board') +
          ' · ' +
          (historical ? historical.state.replaceAll('_', ' ') + ' (see review)' : a.state),
      ),
      facts([
        ['Requested', timeStamp(a.created)],
        ['Updated', timeStamp(a.updated)],
        ['Action', a.action],
        ['Mode', a.mode],
        ['Launch requested', a.attempted ? timeStamp(a.attempted) : '-'],
        ['Provider replied', a.replied ? timeStamp(a.replied) : '-'],
        ['Profile', a.profile || '-'],
        ['Model', a.model || 'Unreported'],
        ['Chat history', a.exported ? a.path : 'Pending write'],
      ]),
      instructionText(a.prompt, 'Saved instruction'),
    );
    if (a.checkout && a.checkout !== (card.checkout || snapshot.root))
      entry.append(element('p', 'meta', 'Conversation checkout · ' + a.checkout));
    if (a.outcome)
      entry.append(
        element('p', 'prose', (historical ? 'Originally recorded outcome · ' : '') + a.outcome),
      );
    if (a.has_packet) {
      const output = instructionText('', 'Exact provider input');
      output.hidden = true;
      entry.append(
        button('View exact provider input', async () => {
          try {
            output.textContent = (await post('packet', { id: card.id, activation: a.id })).packet;
          } catch (error) {
            output.textContent = error.message;
          }
          output.hidden = false;
        }),
        output,
      );
    }
    instructions.append(entry);
  }
  body.append(instructions, referenceBank(card, expanded), reviewHistory(card, expanded));
  if (card.checkpoints?.length) {
    const checkpoints = section('Saved checkpoints');
    for (const checkpoint of card.checkpoints) {
      const entry = element('article', 'entry');
      entry.append(
        facts([
          ['Owner', checkpoint.owner],
          ['Saved', timeStamp(checkpoint.created)],
        ]),
        element('p', 'prose', checkpoint.note),
      );
      checkpoints.append(entry);
    }
    body.append(checkpoints);
  }
  for (const [title, items] of [
    ['Acceptance criteria', card.criteria],
    ['Owned paths', card.scopes],
  ]) {
    if (!items?.length) continue;
    const group = section(title);
    const list = element('ul');
    for (const value of items) list.append(element('li', '', value));
    group.append(list);
    body.append(group);
  }
  const actions = byId('detail-actions');
  actions.replaceChildren();
  function add(kind, label, className) {
    const control = button(label, () => openAction(kind, card, control), className);
    control.dataset.focus = 'action-' + kind;
    control.setAttribute('aria-haspopup', 'dialog');
    actions.append(control);
  }
  add('attribution', 'Edit attribution');
  if (card.id.startsWith('task-') && !card.archived && card.stage !== 'Checking')
    add('paths', 'Edit owned paths');
  if (snapshot.adr_catalog?.length && card.id.startsWith('task-') && card.stage !== 'Checking')
    add('link-phase', card.adr_scope?.parent_id ? 'Change phase link' : 'Link to phase');
  if (itemSessions.has(card.id))
    add('group', phaseSessions.has(card.id) ? 'Group phases' : 'Group session');
  if (
    !card.archived &&
    card.stage !== 'Checking' &&
    card.id.startsWith('task-') &&
    !['running', 'queued'].includes(card.adr_state) &&
    !['ready', 'running', 'queued'].includes(card.plan_state)
  ) {
    add('adr', card.adr_state === 'ready' ? 'Request ADR planner' : 'Create ADR');
  }
  if (card.stage === 'Passed') add('completion-date', 'Edit completion date');
  if (!card.archived && card.stage !== 'Checking') {
    add('move', 'Move');
    if (card.stage === 'Working') add('steer', 'Steer worker');
    if (card.stage !== 'Passed') {
      add(card.owner ? 'release' : 'claim', card.owner ? 'Release' : 'Claim');
      add('complete', 'Mark complete');
    }
    add('archive', 'Archive');
    add('review', 'Request review', 'primary');
  } else if (card.archived) {
    add('archive', 'Restore card', 'primary');
  } else {
    actions.append(element('p', 'muted', 'Review in progress. Results update here.'));
  }
  if (focused) restoreFocus(null, focused, dialog);
  byId('detail-scroll').scrollTop = scroll;
}

async function loadDetail(context) {
  // An older response must never populate a later opening of the same card.
  const attempt = ++context.attempt;
  try {
    const card = await api('card?' + new URLSearchParams({ id: context.id }));
    if (detail !== context || context.attempt !== attempt) return;
    const tasks = relatedTasks(card);
    const linked = [
      ...(card.group ? card.group.members : []),
      card.group_id,
      card.adr_scope?.parent_id,
      ...tasks.map((t) => t.id),
    ]
      .filter(Boolean)
      .map((id) => {
        const item = cardById(id);
        return [
          id,
          item?.title,
          item?.stage,
          item?.archived,
          item?.group_id,
          item?.author,
          item?.author_kind,
          item?.responsible,
          item?.completed_at,
        ];
      });
    const signature = JSON.stringify([card, linked]);
    if (context.signature !== signature) {
      renderDetail(card, tasks);
      context.signature = signature;
    }
  } catch (error) {
    if (detail !== context || context.attempt !== attempt) return;
    context.signature = null;
    byId('detail-body').replaceChildren(
      element('p', 'form-error', error.message),
      button('Retry card', () => loadDetail(context)),
    );
    byId('detail-actions').replaceChildren();
  }
}

function openDetail(id, opener) {
  const link = new URL(location.href);
  link.searchParams.set('card', id);
  history.replaceState(null, '', link);
  detail = { id, opener, key: 'card-' + id, attempt: 0 };
  const card = snapshot?.cards.find((item) => item.id === id);
  byId('detail-id').textContent = id;
  byId('detail-title').textContent = card?.title || 'Card details';
  byId('detail-body').textContent = 'Loading card...';
  byId('detail-actions').replaceChildren();
  if (!byId('detail-dialog').open) byId('detail-dialog').showModal();
  byId('detail-scroll').scrollTop = 0;
  byId('detail-title').focus({ preventScroll: true });
  if (!initialCard) loadDetail(detail);
}

function inputField(name, title, tag = 'input', required = false) {
  const label = element('label', '', title);
  const input = element(tag);
  input.name = name;
  input.setAttribute('aria-label', title);
  input.required = required;
  label.append(input);
  byId('action-fields').append(label);
  return input;
}

function actionHint(text) {
  byId('action-fields').append(element('p', 'muted', text));
}

function setupScopePicker(context) {
  const mode = byId('scope-mode');
  const session = byId('scope-session');
  const options = byId('scope-options');
  const submit = byId('action-submit');
  const ordinary = byId('action-fields');
  const catalog = snapshot.adr_catalog || [];
  const anchor = context.kind === 'group' ? context.card : null;
  mode.value = anchor
    ? anchor.group || phaseSessions.has(anchor.id)
      ? 'bundle'
      : 'session'
    : context.kind === 'link-phase'
      ? 'phase'
      : 'standalone';
  mode.parentElement.hidden = context.kind !== 'create';
  mode.disabled = context.kind !== 'create';
  session.disabled = !!anchor;
  const selection = () => [...options.querySelectorAll('input:checked')].map((box) => box.value);
  const refreshChoice = () => {
    const entry = catalog.find((item) => item.session === session.value);
    const items = entry?.items || entry?.phases || [];
    const phase = options.querySelector('select')?.value;
    const ids = mode.value === 'phase' ? (phase ? [phase] : []) : selection();
    context.scope = { operation: mode.value, session: session.value, ids };
    const selected =
      mode.value === 'session' ? items : mode.value === 'bundle' ? ids.map(cardById) : [];
    const archived = selected.filter((card) => card?.archived).length;
    message(
      'scope-status',
      selected.length
        ? (mode.value === 'bundle'
            ? selected.length + ' selected'
            : quantity(selected.length, 'item')) +
            ' · ' +
            archived +
            ' archived' +
            (archived === selected.length
              ? '. Use Show archived in the stage of the group to see its tile.'
              : '')
        : '',
    );
    if (mode.value === 'standalone') {
      context.updatePreview?.();
      return;
    }
    submit.textContent =
      mode.value === 'phase'
        ? context.kind === 'link-phase'
          ? 'Link to phase'
          : 'Open phase'
        : mode.value === 'bundle'
          ? 'Group selected phases'
          : 'Group whole session';
    submit.disabled =
      mode.value === 'session' ? !items.length : ids.length < (mode.value === 'bundle' ? 2 : 1);
  };
  function renderChoices() {
    ordinary.hidden = ordinary.disabled = mode.value !== 'standalone';
    options.replaceChildren();
    const entry = catalog.find((item) => item.session === session.value);
    const phases = entry?.phases || [];
    const items = entry?.items || phases;
    const phaseLabel = (p) =>
      (cardById(p.id)?.title || p.title) +
      ' · ' +
      stageName(p.stage) +
      (p.archived ? ' · Archived' : '');
    if (mode.value === 'standalone') {
      submit.textContent = 'Create card';
      if (session.value)
        options.append(
          element('p', 'muted', 'Save a portable task entry in this ADR when the card is created.'),
        );
    } else if (mode.value === 'phase') {
      const label = element('label', '', 'ADR phase');
      const select = element('select');
      select.append(new Option('Choose a phase', ''));
      for (const phase of phases) select.append(new Option(phaseLabel(phase), phase.id));
      if (
        context.kind === 'link-phase' &&
        phases.some((p) => p.id === context.card.adr_scope?.parent_id)
      )
        select.value = context.card.adr_scope.parent_id;
      select.disabled = !phases.length;
      label.append(select);
      options.append(label);
      if (context.kind === 'link-phase' && context.card.adr_scope?.parent_id) {
        options.append(
          button('Detach phase', () => {
            const selected = context.scope;
            context.scope = {
              operation: 'phase',
              session: context.card.adr_scope.session,
              ids: [],
            };
            byId('action-form').requestSubmit();
            context.scope = selected;
          }),
        );
      }
    } else if (entry) {
      const bundling = mode.value === 'bundle';
      if (anchor && bundling) {
        const all = button('Group whole session', () => {
          mode.value = 'session';
          renderChoices();
          byId('action-form').requestSubmit();
        });
        all.disabled = !items.length;
        options.append(all);
      }
      options.append(
        element(
          'p',
          'muted',
          bundling
            ? 'Select the phases to group.'
            : 'The group includes current and future items in this ADR session.',
        ),
      );
      const choices = bundling ? phases : items;
      if (choices.some((p) => cardById(p.id)?.group_id))
        options.append(
          element(
            'p',
            'muted',
            'Selected items appear in the newest group. Undo restores the previous grouping.',
          ),
        );
      const list = element('ul', 'scope-choices');
      list.tabIndex = 0;
      list.setAttribute('aria-label', bundling ? 'Session phases' : 'Session items');
      for (const phase of choices) {
        const row = element('li');
        const grouped = !!cardById(phase.id)?.group_id;
        const caption = phaseLabel(phase) + (grouped ? ' · Grouped' : '');
        if (bundling) {
          const label = element('label', 'phase-choice');
          const box = element('input');
          box.type = 'checkbox';
          box.value = phase.id;
          box.checked = phase.id === anchor?.id || !!anchor?.group?.members.includes(phase.id);
          box.disabled = phase.id === anchor?.id;
          label.append(box, element('span', '', caption));
          row.append(label);
          if (anchor && !anchor.group && !box.disabled) {
            const pair = button('Group pair', () => {
              for (const other of options.querySelectorAll('input'))
                other.checked = other === box || other.value === anchor.id;
              refreshChoice();
              byId('action-form').requestSubmit();
            });
            pair.setAttribute('aria-label', 'Group with ' + phase.title);
            row.append(pair);
          }
        } else row.textContent = caption;
        list.append(row);
      }
      options.append(list);
    }
    if (mode.value !== 'standalone' && !catalog.length)
      options.append(element('p', 'muted', 'No ADR sessions are available.'));
    if (entry && !phases.length && ['phase', 'bundle'].includes(mode.value))
      options.append(element('p', 'muted', 'This ADR session has no selectable phases.'));
    refreshChoice();
  }
  function chooseMode() {
    const standalone = mode.value === 'standalone';
    byId('session-prompt').textContent = standalone ? 'Append to ADR session' : 'ADR session';
    session.replaceChildren(new Option(standalone ? 'None · board only' : 'Choose a session', ''));
    for (const item of catalog)
      session.add(
        new Option(
          item.session_name ? item.session_name + ' · ' + item.session : item.session,
          item.session,
        ),
      );
    session.value = anchor
      ? anchor.group?.session || itemSessions.get(anchor.id).session
      : context.kind === 'link-phase'
        ? context.card.adr_scope?.session || ''
        : '';
    renderChoices();
    if (!standalone) context.updatePreview?.();
  }
  mode.onchange = chooseMode;
  session.onchange = renderChoices;
  options.onchange = refreshChoice;
  chooseMode();
}

function reviewFields() {
  action.requestId = crypto.randomUUID();
  const provider = inputField('provider', 'Reviewer', 'select', true);
  provider.add(new Option('Choose a provider', ''));
  for (const item of snapshot.providers) {
    const option = new Option(
      (item.label || item.id) + (item.available ? '' : ' (unavailable)'),
      item.id,
    );
    option.disabled = !item.available;
    provider.add(option);
  }
  const available = snapshot.providers.filter((p) => p.available);
  const preferred =
    snapshot.reviewer || (available.find((p) => p.id === 'codex') || available[0])?.id;
  if (available.some((p) => p.id === preferred)) provider.value = preferred;
  const profile = inputField('profile', 'Review profile', 'select', true);
  for (const item of snapshot.profiles) profile.add(new Option(item.label || item.id, item.id));
  if (snapshot.profiles.some((item) => item.id === 'general')) profile.value = 'general';
  const eligible =
    snapshot.providers.some((item) => item.available) && snapshot.profiles.length > 0;
  if (!eligible)
    actionHint(
      'A configured, available reviewer and a review profile are required to start a check.',
    );
  else
    actionHint(
      'Start check sends this card to the selected reviewer. Follow its progress in Reviews and metrics.',
    );
  byId('action-submit').disabled = !eligible;
}

function actionFields(kind, card, stage) {
  if (kind === 'person') {
    inputField('name', 'Display name', 'input', true).value = stage?.name || '';
    if (stage) {
      const active = inputField('active', 'Directory status', 'select');
      active.add(new Option('Active', 'yes'));
      active.add(new Option('Inactive', 'no'));
      active.value = stage.active ? 'yes' : 'no';
    }
    return;
  }
  if (kind === 'paths') {
    const field = inputField('scopes', 'Owned paths · one per line', 'textarea');
    field.value = (card.scopes || []).join('\n');
    field.spellcheck = false;
    if (card.owner)
      byId('action-fields').append(
        element(
          'p',
          'muted',
          'Claimed by ' + card.owner + '. New paths must not overlap another claimed card.',
        ),
      );
    return;
  }
  if (kind === 'create' || kind === 'attribution') {
    const kindField = inputField('author_kind', 'Author type', 'select');
    for (const name of ['Human', 'Agent', 'Unknown']) kindField.add(new Option(name, name));
    kindField.value = card?.author_kind || 'Human';
    const name = inputField('author', 'Author name', 'input', true);
    name.value = card?.author || 'local user';
    name.setAttribute('list', 'author-names');
    const names = element('datalist');
    names.id = 'author-names';
    for (const p of snapshot.people.filter((p) => p.active))
      names.append(new Option(p.name, p.name));
    byId('action-fields').append(names);
    const responsible = inputField('responsible', 'Responsible human', 'select');
    responsible.add(new Option('Unassigned', ''));
    for (const p of snapshot.people.filter((p) => p.active || p.name === card?.responsible))
      responsible.add(new Option(p.name, p.name));
    responsible.value = card ? card.responsible || '' : snapshot.default_human || '';
  }
  if (kind === 'create') {
    inputField('title', 'Title', 'input', true).maxLength = 300;
    inputField('description', 'Description', 'textarea').maxLength = 16000;
    inputField('scopes', 'Owned paths · one per line', 'textarea');
    inputField('criteria', 'Acceptance criteria · one per line', 'textarea');
    const ref = inputField('chat_ref', 'Chat reference (optional)');
    ref.placeholder = '.chat-history/file.md:line';
    ref.spellcheck = false;
    const adr = inputField('create_adr', 'ADR draft', 'select');
    adr.add(new Option('Create local Markdown draft · no tokens', 'yes'));
    adr.add(new Option('Card only', 'no'));
    adr.value = snapshot.ui_draft_default === true ? 'yes' : 'no';
    const planner = inputField('planner', 'Additional planning agent', 'select');
    planner.add(new Option('None · no model call', ''));
    for (const p of snapshot.providers.filter((p) => p.available))
      planner.add(new Option(p.label + ' · uses tokens', p.id));
    planner.disabled = adr.value === 'no';
    adr.onchange = () => {
      planner.disabled = adr.value === 'no';
      if (planner.disabled) planner.value = '';
    };
  } else if (kind === 'adr') {
    const planner = inputField('planner', 'Planning agent', 'select', card.adr_state === 'ready');
    planner.add(
      new Option(
        card.adr_state === 'ready' ? 'Choose a provider' : 'Local draft only · no tokens',
        '',
      ),
    );
    for (const p of snapshot.providers.filter((p) => p.available))
      planner.add(new Option(p.label + ' · uses tokens', p.id));
  } else if (kind === 'complete' || kind === 'completion-date') {
    const date = inputField(
      'date',
      kind === 'complete' ? 'Completion date (optional)' : 'Recorded completion date',
      'input',
      kind === 'completion-date',
    );
    date.type = 'date';
    if (kind === 'completion-date') date.value = (card.completed_at || '').slice(0, 10);
    if (kind === 'complete')
      actionHint(
        'Leave the date empty to record the current time. Review results and outstanding findings remain visible.',
      );
  } else if (kind === 'move') {
    const select = inputField('stage', 'Destination stage', 'select', true);
    select.add(new Option('Choose a stage', ''));
    for (const value of STAGES.filter((value) => value !== card.stage))
      select.add(new Option(stageName(value), value));
    select.value = stage || '';
    const worker = inputField('worker', 'Working agent (optional)', 'select');
    worker.add(new Option('Leave available to claim', ''));
    for (const s of snapshot.sessions.filter(
      (s) =>
        s.worktree === (card.checkout || snapshot.root) && !['ended', 'closed'].includes(s.state),
    )) {
      worker.add(new Option(s.id, s.id));
    }
    const update = () => {
      worker.parentElement.hidden = select.value !== 'Working' || !!card.owner;
      if (worker.parentElement.hidden) worker.value = '';
      byId('action-submit').textContent =
        select.value === 'Checking' ? 'Choose reviewer' : 'Move card';
      byId('action-submit').disabled = !select.value;
    };
    select.addEventListener('change', update);
    update();
  } else if (kind === 'review') {
    reviewFields();
  } else if (kind === 'claim') {
    const input = inputField('owner', 'Owner or session ID', 'input', true);
    const list = element('datalist');
    list.id = 'session-choices';
    input.setAttribute('list', list.id);
    for (const session of snapshot.sessions.filter(
      (s) => s.worktree === (card.checkout || snapshot.root) && s.state !== 'ended',
    ))
      list.append(new Option(session.provider, session.id));
    byId('action-fields').append(list);
  } else if (kind === 'release') {
    actionHint('Release the claim held by ' + card.owner + ' and return this card to Ready.');
  } else if (kind === 'archive') {
    actionHint(
      card.archived
        ? 'Return this card and its evidence to the work queue.'
        : 'Keep this card and its evidence in the searchable archive.',
    );
  }
}

function openAction(kind, card, opener, stage) {
  const dialog = byId('action-dialog');
  const labels = {
    steer: ['Steer worker', 'Save instruction'],
    create: ['New card', 'Create card'],
    group: [
      card?.group ? 'Change group' : phaseSessions.has(card?.id) ? 'Group phases' : 'Group session',
      'Group selected phases',
    ],
    'link-phase': ['Link to phase', 'Link to phase'],
    move: ['Move card', 'Move card'],
    review: ['Dispatch a review', 'Start check'],
    claim: ['Claim card', 'Claim card'],
    release: ['Release card', 'Release claim'],
    archive: card?.archived ? ['Unarchive card', 'Unarchive'] : ['Archive card', 'Archive card'],
    attribution: ['Edit attribution', 'Save attribution'],
    paths: ['Edit owned paths', 'Save paths'],
    person: ['Owner directory', 'Save person'],
    complete: ['Mark complete', 'Mark complete'],
    'completion-date': ['Edit completion date', 'Save date'],
    adr: ['Prepare ADR', 'Start'],
  };
  // Keep the original version throughout a dialog, including on reconnect.
  action = {
    kind,
    card,
    opener,
    extra: stage,
    key: opener?.dataset.focus,
    busy: false,
    requestId: crypto.randomUUID(),
  };
  byId('action-context').textContent = card?.title || 'Work queue';
  byId('action-title').textContent = labels[kind][0];
  byId('action-fields').oninput = byId('action-fields').onchange = null;
  byId('action-fields').replaceChildren();
  // A new form replaces any text typed into the previous one.
  typedDialogs.delete(dialog);
  message('action-error', '');
  byId('action-submit').textContent = labels[kind][1];
  byId('action-submit').disabled = false;
  byId('action-fields').disabled = false;
  byId('action-fields').hidden = false;
  actionFields(kind, card, stage);
  const hasScopes = ['create', 'group', 'link-phase'].includes(kind);
  byId('scope-fields').hidden = !hasScopes;
  byId('scope-fields').disabled = !hasScopes;
  if (hasScopes) setupScopePicker(action);
  if (
    [
      'steer',
      'create',
      'move',
      'claim',
      'release',
      'adr',
      'review',
      'complete',
      'archive',
    ].includes(kind)
  )
    attachPreview(action);
  if (!dialog.open) dialog.showModal();
  dialog.scrollTop = 0;
  (
    (hasScopes &&
      (kind === 'create'
        ? byId('scope-mode')
        : kind === 'link-phase'
          ? byId('scope-session')
          : byId('scope-options').querySelector('button,input:not(:disabled)'))) ||
    dialog.querySelector('#action-fields :is(input,select,textarea)') ||
    byId('action-submit')
  ).focus();
}

function payloadFor(context, form) {
  const value = (name) => String(form.get(name) || '').trim();
  const lines = (name) =>
    value(name)
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);
  const people = {
    author: value('author'),
    author_kind: value('author_kind'),
    responsible: value('responsible'),
  };
  if (context.kind === 'person')
    return { name: value('name'), previous: context.extra?.name, active: value('active') !== 'no' };
  if (context.kind === 'create')
    return {
      title: value('title'),
      description: value('description'),
      ...people,
      request_id: context.requestId,
      create_adr: value('create_adr') === 'yes',
      planner: value('planner'),
      ...(byId('scope-session').value ? { append_session: byId('scope-session').value } : {}),
      scopes: lines('scopes'),
      criteria: lines('criteria'),
      chat_ref: value('chat_ref'),
    };
  const body = { id: context.card.id, version: context.card.version };
  switch (context.kind) {
    case 'steer':
      return body;
    case 'attribution':
      return { ...body, ...people };
    case 'paths':
      return { ...body, scopes: lines('scopes') };
    case 'adr':
      return { ...body, planner: value('planner') };
    case 'complete':
    case 'completion-date':
      return { ...body, date: value('date') };
    case 'move':
      return { ...body, stage: value('stage') };
    case 'archive':
      return { ...body, archived: !context.card.archived };
    case 'claim':
      return { ...body, owner: value('owner'), checkout: context.card.checkout || snapshot.root };
    case 'release':
      return { ...body, owner: context.card.owner };
    case 'review':
      return {
        ...body,
        provider: value('provider'),
        profile: value('profile'),
        request_id: context.requestId,
      };
  }
}

function effectiveAction(context) {
  if (context.scope && context.scope.operation !== 'standalone') {
    const { operation, session, ids } = context.scope;
    if (operation === 'phase' && context.kind === 'create')
      return { kind: 'open-phase', data: { id: ids[0] } };
    const data = { operation, session };
    if (operation !== 'session') data.ids = ids;
    if (context.kind === 'link-phase')
      Object.assign(data, { id: context.card.id, version: context.card.version });
    const signature = JSON.stringify(data);
    if (signature !== context.scopeSignature) {
      context.scopeSignature = signature;
      context.requestId = crypto.randomUUID();
    }
    return { kind: 'scope', data: { ...data, request_id: context.requestId } };
  }
  const form = new FormData(byId('action-form'));
  const data = payloadFor(context, form);
  let kind = context.kind;
  if (kind === 'move' && data.stage === 'Working' && form.get('worker')) {
    kind = 'claim';
    delete data.stage;
    data.owner = form.get('worker');
    data.checkout = context.card.checkout || snapshot.root;
  }
  if (context.steering) {
    data.steer = context.steering.value;
    data.request_id = context.requestId;
  }
  return { kind, data };
}

function attachPreview(context) {
  const form = byId('action-form');
  const steer = inputField('steer', 'Optional steering', 'textarea');
  steer.maxLength = 3000;
  if (context.kind === 'steer') {
    steer.required = true;
    steer.parentElement.firstChild.textContent = 'Updated worker instruction';
    steer.setAttribute('aria-label', 'Updated worker instruction');
  }
  context.steering = steer;
  const panel = section('Instruction preview');
  panel.classList.add('instruction-preview');
  const mode = element('p', 'prose');
  mode.setAttribute('role', 'status');
  const prompt = instructionText('', 'Instruction preview');
  panel.append(mode, prompt);
  byId('action-fields').append(panel);
  let timer,
    sequence = 0,
    previousInputs;
  function update() {
    if (action !== context || context.busy) return;
    if (context.scope && context.scope.operation !== 'standalone') {
      clearTimeout(timer);
      ++sequence;
      panel.hidden = true;
      previousInputs = undefined;
      context.previewHash = '';
      return;
    }
    const { kind, data } = effectiveAction(context);
    const signature = JSON.stringify([kind, { ...data, request_id: undefined }]);
    if (signature === previousInputs) return;
    previousInputs = signature;
    context.requestId = crypto.randomUUID();
    data.request_id = context.requestId;
    clearTimeout(timer);
    const ticket = ++sequence;
    const nextDialog = kind === 'move' && ['Checking', 'Passed'].includes(data.stage);
    steer.parentElement.hidden = nextDialog;
    panel.hidden = nextDialog;
    context.previewHash = '';
    if (nextDialog) {
      byId('action-submit').disabled = false;
      return;
    }
    byId('action-submit').disabled = true;
    prompt.textContent = '';
    if (!form.checkValidity()) {
      mode.textContent = 'Complete the required fields to preview this instruction.';
      return;
    }
    mode.textContent = 'Preparing instruction...';
    timer = setTimeout(async () => {
      try {
        const preview = await post('preview', { action: kind, ...data });
        if (action !== context || ticket !== sequence) return;
        mode.textContent =
          preview.mode +
          (preview.target ? ' · ' + preview.target : '') +
          (preview.mode.startsWith('Provider')
            ? '. The launcher attaches card evidence. The exact input is available on the card after preparation.'
            : '');
        prompt.textContent = preview.prompt;
        context.previewHash = preview.preview_hash;
        byId('action-submit').disabled = false;
      } catch (error) {
        if (action === context && ticket === sequence) mode.textContent = error.message;
      }
    }, 100);
  }
  const fields = byId('action-fields');
  fields.oninput = fields.onchange = update;
  context.updatePreview = update;
  update();
}

async function submitAction(event) {
  event.preventDefault();
  const context = action;
  if (!context || context.busy) return;
  const form = byId('action-form');
  const { kind, data: payload } = effectiveAction(context);
  if (kind === 'open-phase') {
    if (payload.id) {
      context.openAfter = payload.id;
      byId('action-dialog').close();
    }
    return;
  }
  if (context.kind === 'move' && payload.stage === 'Passed') {
    openAction('complete', context.card, context.opener);
    return;
  }
  if (context.kind === 'move' && payload.stage === 'Checking') {
    openAction('review', context.card, context.opener);
    return;
  }
  if (kind !== 'scope' && context.steering && !context.previewHash) return;
  if (kind !== 'scope' && context.previewHash) payload.preview_hash = context.previewHash;
  context.busy = true;
  message('action-error', '');
  const submit = byId('action-submit');
  const caption = submit.textContent;
  submit.textContent = 'Submitting...';
  const enabled = [...form.elements].filter((el) => !el.disabled);
  for (const control of enabled) control.disabled = true;
  let result;
  let conflict = false;
  try {
    result = await post(kind, payload);
    // Keep the form modal until tiles and the detail drawer have the committed version.
    // A quick follow-up such as Complete > Archive must use the new revision.
    await refresh();
  } catch (error) {
    conflict = error.status === 409;
    message(
      'action-error',
      error.message + (conflict ? ' Close this dialog to use the latest card.' : ''),
    );
    if (conflict) refresh();
    return;
  } finally {
    context.busy = false;
    for (const control of enabled) control.disabled = false;
    if (!action || action === context) {
      submit.textContent = caption;
      submit.disabled = conflict;
    }
  }
  const notices = {
    create: payload.append_session
      ? 'Card created and appended to the ADR session.'
      : 'Card created.',
    scope:
      payload.operation === 'phase'
        ? payload.ids?.length
          ? 'Phase linked.'
          : 'Phase detached.'
        : payload.operation === 'session'
          ? 'ADR session grouped.'
          : 'Phases grouped.',
    move: 'Moved to ' + payload.stage + '.',
    release: 'Claim released.',
    claim: 'Claimed by ' + payload.owner + '.',
    archive: payload.archived ? 'Card archived.' : 'Card restored.',
    review: 'Review requested' + (result?.state ? ' · ' + result.state : '') + '.',
  };
  if (kind === 'scope' && payload.operation !== 'phase') context.openAfter = result.id;
  byId('action-dialog').close();
  announce(result.warning || notices[kind] || 'Saved.');
}

// The × button, Cancel and a click outside all close a dialog here. An action that is still
// submitting stays open until the service answers.
function dismissDialog(dialog) {
  if (dialog.id === 'action-dialog' && action?.busy) return;
  dialog.close();
}

// Dialogs holding text typed since they opened. A click outside leaves such a dialog open, so a
// stray click cannot throw a draft away; × and Cancel still discard it, as before.
const typedDialogs = new WeakSet();

// A click outside an open dialog closes it the way its × does. The press must start and end
// outside, so a text selection dragged out of the dialog keeps it open, and the click that
// opened it never counts. Only the top dialog sees the press: while a modal dialog is open, the
// page and any dialog beneath it are inert. Escape is the browser's own cancel for a modal.
function closeOnOutsideClick(dialog, noteId) {
  let pressedOutside = false;
  const outside = (event) => {
    // A press on the backdrop targets the dialog itself, outside its box.
    if (event.target !== dialog) return false;
    const box = dialog.getBoundingClientRect();
    return (
      event.clientX < box.left ||
      event.clientX > box.right ||
      event.clientY < box.top ||
      event.clientY > box.bottom
    );
  };
  dialog.addEventListener('pointerdown', (event) => {
    pressedOutside = event.button === 0 && outside(event);
  });
  dialog.addEventListener('click', (event) => {
    if (!pressedOutside || !outside(event)) return;
    pressedOutside = false;
    if (!typedDialogs.has(dialog)) {
      dismissDialog(dialog);
      return;
    }
    const note = noteId && byId(noteId);
    if (!note) return;
    if (note.hidden) message(noteId, 'Your typed text is not saved. Use × to discard it.');
    note.scrollIntoView({ block: 'nearest' });
  });
  dialog.addEventListener('input', (event) => {
    const text = event.target.matches('textarea, input:not([type="checkbox"], [type="radio"])');
    if (event.isTrusted && text) typedDialogs.add(dialog);
  });
  dialog.addEventListener('close', () => {
    pressedOutside = false;
    typedDialogs.delete(dialog);
  });
}

function wireDialogs() {
  for (const control of document.querySelectorAll('[data-close]')) {
    control.addEventListener('click', () => dismissDialog(control.closest('dialog')));
  }
  closeOnOutsideClick(byId('detail-dialog'));
  closeOnOutsideClick(byId('action-dialog'), 'action-error');
  closeOnOutsideClick(byId('connection-dialog'), 'origin-error');
  byId('action-dialog').addEventListener('cancel', (event) => {
    if (action?.busy) event.preventDefault();
  });
  byId('action-dialog').addEventListener('close', () => {
    const previous = action;
    action = null;
    if (previous?.openAfter) openDetail(previous.openAfter, detail?.opener || previous.opener);
    else if (previous) restoreFocus(previous.opener, previous.key);
  });
  byId('detail-dialog').addEventListener('close', () => {
    const previous = detail;
    detail = null;
    initialCard = null;
    const link = new URL(location.href);
    link.searchParams.delete('card');
    history.replaceState(null, '', link);
    if (previous) restoreFocus(previous.opener, previous.key);
  });
  byId('action-form').addEventListener('submit', submitAction);
  byId('new-card').addEventListener('click', (event) =>
    openAction('create', null, event.currentTarget),
  );
}

function wireFilters() {
  const jump = byId('jump-select');
  selectOptions(jump, STAGES, 'Choose stage', '');
  for (const option of jump.options)
    if (option.value === 'Passed') option.textContent = 'Completed';
  jump.addEventListener('change', () => {
    const heading = byId('stage-' + STAGES.indexOf(jump.value));
    heading?.focus();
    heading?.scrollIntoView({ block: 'start' });
    jump.value = '';
  });
  for (const tab of document.querySelectorAll('[data-view]'))
    tab.addEventListener('click', () => setView(tab.dataset.view));
  byId('filters').addEventListener('submit', (event) => event.preventDefault());
  for (const [id, field, eventName] of [
    ['search', 'query', 'input'],
    ['feature', 'feature', 'change'],
    ['owner', 'owner', 'change'],
  ]) {
    byId(id).addEventListener(eventName, (event) => {
      viewFilters[view][field] = event.target.value;
      archivePage = 0;
      if (snapshot) renderWorkspace();
    });
  }
  byId('clear-filters').addEventListener('click', () => {
    viewFilters[view] = { query: '', feature: '', owner: '' };
    archivePage = 0;
    setView(view);
    byId('search').focus();
  });
}

function wireDragAndDrop() {
  const board = byId('board');
  let target = null;
  function highlight(lane) {
    if (target === lane) return;
    target?.classList.remove('drop-target');
    target = lane;
    target?.classList.add('drop-target');
  }
  board.addEventListener('dragstart', (event) => {
    const tile = event.target.closest('[data-card]');
    if (!tile) return;
    const card = snapshot.cards.find((item) => item.id === tile.dataset.card);
    if (!card || card.group || !tile.draggable) return;
    dragged = { card, opener: tile.querySelector('button') };
    event.dataTransfer.setData('text/plain', card.id);
    event.dataTransfer.effectAllowed = 'move';
  });
  board.addEventListener('dragover', (event) => {
    if (!dragged) return;
    const lane = event.target.closest('.lane');
    if (!lane) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
    highlight(lane);
  });
  board.addEventListener('dragleave', (event) => {
    if (!target?.contains(event.relatedTarget)) highlight(null);
  });
  board.addEventListener('drop', (event) => {
    if (!dragged) return;
    event.preventDefault();
    const lane = event.target.closest('.lane');
    const { card, opener } = dragged;
    dragged = null;
    highlight(null);
    if (!lane) return;
    const stage = STAGES[Number(lane.dataset.stage)];
    if (stage === card.stage) return;
    if (stage === 'Checking') openAction('review', card, opener);
    else if (stage === 'Passed') openAction('complete', card, opener);
    else openAction('move', card, opener, stage);
  });
  board.addEventListener('dragend', () => {
    dragged = null;
    highlight(null);
    if (snapshot) renderWorkspace();
  });
}

function wireConnection() {
  const dialog = byId('connection-dialog');
  byId('mode').textContent = hasOverride
    ? 'Live Server · explicit service origin'
    : 'Board service · same origin';
  byId('page-origin').textContent = location.origin;
  byId('same-origin').hidden = !hasOverride;
  let opener;
  for (const id of ['connection-button', 'connection-help']) {
    byId(id).addEventListener('click', (event) => {
      opener = event.currentTarget;
      byId('api-origin').value = hasOverride && apiBase ? apiBase : '';
      message('origin-error', '');
      dialog.showModal();
      byId('connection-title').focus();
    });
  }
  dialog.addEventListener('close', () =>
    restoreFocus(opener?.getClientRects().length ? opener : byId('connection-button')),
  );
  byId('retry').addEventListener('click', reconnect);
  byId('origin-form').addEventListener('submit', (event) => {
    event.preventDefault();
    try {
      const origin = serviceOrigin(byId('api-origin').value.trim());
      const next = new URL(location.href);
      next.searchParams.set('api', origin);
      location.assign(next.href);
    } catch (error) {
      message('origin-error', error.message);
    }
  });
  byId('same-origin').addEventListener('click', () => {
    const next = new URL(location.href);
    next.searchParams.delete('api');
    location.assign(next.href);
  });
  window.addEventListener('online', reconnect);
  window.addEventListener('offline', () => {
    closeStream();
    readError = 'Connection interrupted. Reconnecting when the board service is available.';
    connectionStatus();
  });
  window.addEventListener('pagehide', () => {
    suspended = true;
    closeStream();
    clearInterval(heartbeat);
  });
  window.addEventListener('pageshow', (event) => {
    if (event.persisted) resume();
  });
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) refresh();
  });
}

wireDialogs();
wireFilters();
wireDragAndDrop();
wireConnection();
try {
  const saved = JSON.parse(localStorage.getItem('workboard-lanes:' + apiBase));
  if (Array.isArray(saved)) {
    archivedLanes.clear();
    saved.filter((v) => STAGES.includes(v)).forEach((v) => archivedLanes.add(v));
  }
} catch {}
if (['sessions', 'archive', 'settings'].includes(pageUrl.searchParams.get('view')))
  setView(pageUrl.searchParams.get('view'));
connectionStatus();
if (configError)
  byId('view-summary').textContent = 'Choose a local service in connection settings.';
else {
  if (initialCard) openDetail(initialCard, document.querySelector('[aria-current="page"]'));
  resume();
}
