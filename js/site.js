/* ========================================
   UTILITIES
   ======================================== */

const biasColors = {
    'Right':       '#FF6666',
    'Lean Right':  '#E6B3B3',
    'Center':      '#CCCCCC',
    'Unspecified': '#CCCCCC',
    'Lean Left':   '#B3D9E6',
    'Left':        '#6699FF'
};

function formatDate(date) {
    const monthNames = ['January','February','March','April','May','June',
                        'July','August','September','October','November','December'];
    return monthNames[date.getUTCMonth()] + ' ' + date.getUTCDate() + ', ' + date.getUTCFullYear();
}

function addCommas(n) {
    return n.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

function scrollToTop(selector) {
    const node = document.querySelector(selector);
    if (!node) return;
    d3.select(node)
        .transition()
        .duration(750)
        .tween('scrollTop', function() {
            const i = d3.interpolateNumber(node.scrollTop, 0);
            return t => { node.scrollTop = i(t); };
        });
}

async function loadCsv(gzUrl) {
    try {
        const res = await fetch(gzUrl, { cache: 'no-store' });
        if (res.ok) {
            const ds = new DecompressionStream('gzip');
            const text = await new Response(res.body.pipeThrough(ds)).text();
            return d3.csvParse(text);
        }
    } catch(e) { /* fall through to plain CSV */ }
    const plainUrl = gzUrl.replace(/\.gz$/, '');
    const res = await fetch(plainUrl, { cache: 'no-store' });
    if (!res.ok) throw new Error('Failed to fetch ' + plainUrl + ' (' + res.status + ')');
    return d3.csvParse(await res.text());
}

function escapeHtml(s) {
    return String(s ?? '')
        .replace(/&/g,'&amp;').replace(/</g,'&lt;')
        .replace(/>/g,'&gt;').replace(/"/g,'&quot;')
        .replace(/'/g,'&#39;');
}

function escapeRegex(s) {
    return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function parseAliases(raw) {
    if (!raw || raw.trim() === '[]') return [];
    const matches = raw.match(/'([^']+)'/g);
    return matches ? matches.map(s => s.slice(1, -1)) : [];
}

function buildHighlighter(substack) {
    const candidates = [
        substack.substackName,
        substack.authorName,
        substack.lastName,
        ...parseAliases(substack.authorAliases)
    ].filter(s => s && s.trim());

    const unique = [...new Set(candidates)].sort((a, b) => b.length - a.length);

    if (!unique.length) return text => escapeHtml(text);

    return function highlight(text) {
        let s = escapeHtml(text);
        for (const name of unique) {
            const escaped = escapeHtml(name);
            const pattern = new RegExp(escapeRegex(escaped), 'gi');
            s = s.replace(pattern, '<b class="name-highlight">$&</b>');
        }
        return s;
    };
}

/* ========================================
   CSV EXPORT
   ======================================== */

function escapeCSV(val) {
    if (val == null) return '';
    const s = String(val).replace(/\r?\n/g, ' ');
    if (s.includes(',') || s.includes('"') || s.includes('\n')) {
        return '"' + s.replace(/"/g, '""') + '"';
    }
    return s;
}

function generateCsv(stories) {
    const cols = ['substackId','id','publishDate','title','url','publication',
                  'authorList','bias','mediaOutletType'];
    const header = cols.join(',');
    const rows = stories.map(s => cols.map(c => escapeCSV(s[c])).join(','));
    return [header, ...rows].join('\n');
}

function downloadCsv(content, filename) {
    const blob = new Blob([content], { type: 'text/csv;charset=utf-8;' });
    const url  = URL.createObjectURL(blob);
    const a    = document.createElement('a');
    a.href     = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
}

function generateFilename(prefix) {
    return prefix + '-' + new Date().toISOString().slice(0, 10) + '.csv';
}

/* ========================================
   ROW CHART WRAPPER
   ======================================== */

class RowChart {
    constructor(facts, attribute, width, maxItems, updateFn, title, dim, parentSelector, showSearch) {
        this.title = title;
        this.field = attribute;
        this.dim   = dim ? dim : facts.dimension(dc.pluck(attribute));
        this.group = this.dim.group().reduceSum(dc.pluck('count'));
        this.group = RowChart.removeZeroes(this.group);

        const ROW_HEIGHT = 18;
        const MARGINS = { top: 0, right: 10, bottom: 20, left: 10 };

        const container = d3.select(parentSelector)
            .append('div')
            .attr('id', 'chart-' + attribute);

        const titleRow = container.append('div').attr('class', 'chart-title');
        titleRow.append('span').attr('class', 'chart-title-text').text(title);
        titleRow.append('span').attr('class', 'chart-title-count')
                .attr('id', 'chart-' + attribute + '-count');

        const contentId = 'chart-' + attribute + '-content';
        const group = this.group;
        const chartRef = { chart: null };

        if (showSearch) {
            const placeholder = attribute === 'publication' ? 'Find a publication' : 'Find an author';
            const searchContainer = container.append('div').attr('class', 'chart-search-container');
            const searchInput = searchContainer.append('input')
                .attr('type', 'text').attr('class', 'chart-search')
                .attr('placeholder', placeholder).attr('spellcheck', 'false');
            searchContainer.append('span').attr('class', 'chart-search-icon').html('⌕');
            const clearBtn = searchContainer.append('button')
                .attr('class', 'chart-search-clear').attr('type', 'button').text('✕');
            const dropdown = searchContainer.append('div').attr('class', 'chart-search-dropdown');
            let selectedIndex = -1;

            const getAllItems = () => group.top(Infinity).filter(d => d.value > 0);

            const renderDropdown = (term) => {
                if (!term) { dropdown.style('display', 'none'); return; }
                const matches = getAllItems()
                    .filter(d => d.key.toLowerCase().includes(term.toLowerCase()))
                    .slice(0, 12);
                if (!matches.length) { dropdown.style('display', 'none'); return; }
                dropdown.html('');
                matches.forEach((d, i) => {
                    dropdown.append('div')
                        .attr('class', 'chart-search-item' + (i === selectedIndex ? ' selected' : ''))
                        .attr('data-value', d.key)
                        .html(`<span class="item-name">${escapeHtml(d.key)}</span><span class="item-count">${d.value.toLocaleString()}</span>`);
                });
                dropdown.style('display', 'block');
                dropdown.selectAll('.chart-search-item').on('mousedown', function(event) {
                    event.preventDefault();
                    selectItem(d3.select(this).attr('data-value'));
                });
            };

            const selectItem = (value) => {
                if (chartRef.chart) { chartRef.chart.filter(value); dc.redrawAll(); updateFn(); }
                searchInput.property('value', value);
                searchInput.classed('has-selection', true);
                searchContainer.classed('has-selection', true);
                dropdown.style('display', 'none');
                selectedIndex = -1;
            };

            searchInput.on('input', function() {
                searchInput.classed('has-selection', false);
                searchContainer.classed('has-selection', false);
                selectedIndex = -1;
                renderDropdown(this.value);
            });

            searchInput.on('keydown', function(event) {
                const items = dropdown.selectAll('.chart-search-item');
                const count = items.size();
                if (event.key === 'ArrowDown') {
                    event.preventDefault();
                    selectedIndex = Math.min(selectedIndex + 1, count - 1);
                    items.classed('selected', (d, i) => i === selectedIndex);
                } else if (event.key === 'ArrowUp') {
                    event.preventDefault();
                    selectedIndex = Math.max(selectedIndex - 1, 0);
                    items.classed('selected', (d, i) => i === selectedIndex);
                } else if (event.key === 'Enter' && selectedIndex >= 0) {
                    event.preventDefault();
                    const sel = items.filter((d, i) => i === selectedIndex);
                    if (!sel.empty()) selectItem(sel.attr('data-value'));
                } else if (event.key === 'Escape') {
                    dropdown.style('display', 'none'); selectedIndex = -1;
                }
            });

            searchInput.on('blur', () => setTimeout(() => dropdown.style('display', 'none'), 150));

            clearBtn.on('click', () => {
                if (searchInput.classed('has-selection') && chartRef.chart) {
                    chartRef.chart.filter(searchInput.property('value'));
                    dc.redrawAll(); updateFn();
                }
                searchInput.property('value', '');
                searchInput.classed('has-selection', false);
                searchContainer.classed('has-selection', false);
                dropdown.style('display', 'none');
                selectedIndex = -1;
            });

            this._clearSearch = () => {
                searchInput.property('value', '');
                searchInput.classed('has-selection', false);
                searchContainer.classed('has-selection', false);
                dropdown.style('display', 'none');
            };
        }

        container.append('div').attr('id', contentId).attr('class', 'chart-scroll');

        const publicationColorMap = {};
        facts.all().forEach(r => {
            if (!publicationColorMap[r.publication]) {
                publicationColorMap[r.publication] = biasColors[r.bias] || '#c6dbef';
            }
        });

        this.chart = dc.rowChart('#chart-' + attribute + '-content')
            .dimension(this.dim)
            .group(this.group)
            .data(d => d.top(maxItems))
            .width(width)
            .height(Math.max(1, Math.min(maxItems, this.group.all().length)) * ROW_HEIGHT + MARGINS.top + MARGINS.bottom)
            .fixedBarHeight(ROW_HEIGHT)
            .margins(MARGINS)
            .elasticX(true)
            .colors(d => {
                if (attribute === 'bias')        return biasColors[d] || '#c6dbef';
                if (attribute === 'publication') return publicationColorMap[d] || '#c6dbef';
                return '#c6dbef';
            })
            .label(d => `${d.key}  (${d.value.toLocaleString()})`)
            .labelOffsetX(5)
            .on('filtered', () => updateFn())
            .on('pretransition', chart => {
                chart.selectAll('g.axis').remove();
                chart.selectAll('path.domain').remove();
                chart.selectAll('.grid-line').remove();
                const filters = chart.filters();
                chart.selectAll('g.row rect').each(function(d) {
                    const rect = d3.select(this);
                    rect.attr('stroke', filters.includes(d.key) ? '#333' : null)
                        .attr('stroke-width', filters.includes(d.key) ? 2 : null);
                });
            });

        this.chart.xAxis().ticks(0).tickSize(0).tickFormat(() => '');

        const adjustHeight = () => {
            const visible = this.group.top(maxItems).length;
            this.chart.height(Math.max(1, visible) * (ROW_HEIGHT + 2) + MARGINS.top + MARGINS.bottom);
        };
        this.chart.on('preRender', adjustHeight);
        this.chart.on('preRedraw', adjustHeight);

        const countEl = d3.select('#chart-' + attribute + '-count');
        const updateCount = () => {
            const filters = this.chart.filters();
            countEl.text(filters && filters.length > 0
                ? filters.length.toLocaleString()
                : this.group.top(maxItems).length.toLocaleString());
        };
        this.chart.on('postRender', updateCount);
        this.chart.on('postRedraw', updateCount);

        chartRef.chart = this.chart;
    }

    static removeZeroes(group) {
        const keep = d => d.value > 0;
        return {
            all: () => group.all().filter(keep),
            top: n  => group.top(Infinity).filter(keep).slice(0, n)
        };
    }
}

/* ========================================
   STORY LIST
   ======================================== */

function renderStories(stories, sentencesMap, highlight, containerSelector) {
    const sorted = [...stories]
        .sort((a, b) => new Date(b.date) - new Date(a.date))
        .slice(0, 60);

    let html;
    if (!sorted.length) {
        html = '<div style="padding:20px;color:#666;">No stories found for the selected filters.</div>';
    } else {
        html = sorted.map((story, i) => {
            const hasBias = story.bias && story.bias !== 'Unspecified';
            const biasColor = hasBias ? (biasColors[story.bias] || '#ccc') : null;
            const biasIndicator = hasBias
                ? `<div class="story-bias" style="--bias-color:${biasColor}">
                       <span class="story-bias-dot" aria-hidden="true"></span>
                       ${escapeHtml(story.bias)}
                   </div>` : '';
            const indicatorClass = hasBias ? 'has-right-indicator' : '';
            const isBook = story.mediaOutletType === 'Books';
            const imgWidth = isBook ? 66 : 100;
            const imgClass = 'story-image' + (isBook ? ' portrait' : '');

            const dateStr = formatDate(story.date);
            const authorPart = story.authorList ? ` · by ${escapeHtml(story.authorList)}` : '';
            const dateAuthorLine = `<div class="story-date-author">${dateStr}${authorPart}</div>`;

            const sentences = sentencesMap.get(story.id) || [];
            const sentencesHtml = sentences.length
                ? `<div class="story-sentences">${
                    sentences.map(s =>
                        `<blockquote class="story-quote">${highlight(s.sentence)}</blockquote>`
                    ).join('')
                  }</div>`
                : '';

            return `
                <div class="story ${indicatorClass}" data-url="${escapeHtml(story.url)}" data-pos="${i}">
                    <div class="story-main">
                        <img class="${imgClass}"
                             src="${escapeHtml(story.image || '')}"
                             onload="this.classList.add('loaded')"
                             onerror="this.style.display='none'"
                             height="100" width="${imgWidth}">
                        <div class="story-body">
                            <div class="story-meta">
                                <span class="story-publication">${escapeHtml(story.publication)}</span>
                            </div>
                            <h3 class="story-title">${escapeHtml(story.title)}</h3>
                            ${dateAuthorLine}
                        </div>
                        ${biasIndicator}
                    </div>
                    ${sentencesHtml}
                </div>`;
        }).join('');
    }

    const container = d3.select(containerSelector);
    container.html(html);
    container.selectAll('.story').on('click', function() {
        const url = d3.select(this).attr('data-url');
        if (url) window.open(url, '_blank', 'noopener');
    });
}

/* ========================================
   FILTER UI
   ======================================== */

function renderMenuInfo(storyCount, hasFilters, pubCount, singlePubName) {
    const clearBtn = hasFilters
        ? `<button id="clear-filters" class="clear-button">Show All</button>` : '';
    let pubText = '';
    if (singlePubName) {
        pubText = ` in ${escapeHtml(singlePubName)}`;
    } else if (pubCount !== null) {
        pubText = ` in ${addCommas(pubCount)} publication${pubCount === 1 ? '' : 's'}`;
    }
    const word = storyCount === 1 ? 'story' : 'stories';
    d3.select('#menu-info').html(`
        ${clearBtn}
        <span class="case-count">${addCommas(storyCount)} ${word}${pubText}</span>
    `);
}

function renderFilterBadges(filterTypes) {
    if (!filterTypes || !filterTypes.length) return '';
    return filterTypes.map(ft => {
        const badges = ft.filters.map(v =>
            `<span class="filter-value-badge" data-filter-name="${escapeHtml(ft.name)}" data-filter-value="${escapeHtml(v)}">
                ${escapeHtml(v)} <span class="filter-value-close">✕</span>
             </span>`
        ).join('');
        return `<div class="filter-box">
                    <div class="filter-box-title">${escapeHtml(ft.name)}</div>
                    <div class="filter-box-values">${badges}</div>
                </div>`;
    }).join('');
}

function renderFiltersContainer(filterTypes) {
    const hasActive = filterTypes && filterTypes.length > 0;
    const el = d3.select('#filters');
    el.classed('no-filters', !hasActive);
    if (hasActive) {
        el.html(`<div class="filter-boxes-container">${renderFilterBadges(filterTypes)}</div>`);
    }
}

/* ========================================
   HOME VIEW
   ======================================== */

class HomeView {
    async render() {
        const overlay = document.getElementById('loading-overlay');
        overlay.classList.replace('loading-hidden', 'loading-visible');

        try {
            const substacks = await loadCsv('data/substacks.csv.gz');

            // Update header
            document.getElementById('header-title').innerHTML =
                'Cited <span class="title-sub-inline">Substack Coverage</span>';
            document.getElementById('substack-site-link').style.display = 'none';
            const authorEl = document.getElementById('substack-author');
            if (authorEl) authorEl.textContent = '';

            // Show home, hide detail
            document.getElementById('home-view').style.display = '';
            document.getElementById('detail-view').style.display = 'none';

            // Render table — active, non-abandoned substacks only
            const active = substacks.filter(s => s.active === 'True' && s.abandoned !== 'True');
            let maxSentence = 1;
            let maxStory = 1;
            for (const s of active) {
                const sc = parseInt(s.sentenceCount, 10);
                const st = parseInt(s.storyCount, 10);
                if (Number.isFinite(sc)) maxSentence = Math.max(maxSentence, sc);
                if (Number.isFinite(st)) maxStory = Math.max(maxStory, st);
            }

            const grid = document.getElementById('substacks-grid');
            grid.innerHTML = `
                <table class="substacks-table">
                    <thead>
                        <tr>
                            <th>Newsletter</th>
                            <th>Author</th>
                            <th>Since</th>
                            <th class="th-field">Stories</th>
                            <th class="th-field">Sentences</th>
                            <th class="th-field">top3MediaOutlets</th>
                            <th></th>
                        </tr>
                    </thead>
                    <tbody>
                        ${active.map(s => {
                            const siteUrl = (s.customDomain && s.customDomain.trim())
                                ? s.customDomain : (s.substackUrl || '');
                            const startYear = s.startDate ? s.startDate.slice(0, 4) : '';
                            const sc = parseInt(s.sentenceCount, 10);
                            const st = parseInt(s.storyCount, 10);
                            const sentenceDisp = Number.isFinite(sc) ? sc.toLocaleString() : escapeHtml(s.sentenceCount || '');
                            const storyDisp = Number.isFinite(st) ? st.toLocaleString() : escapeHtml(s.storyCount || '');
                            const outlets = s.top3MediaOutlets != null && String(s.top3MediaOutlets).trim()
                                ? escapeHtml(String(s.top3MediaOutlets).trim()) : '';
                            const scPct = Number.isFinite(sc) && maxSentence > 0
                                ? Math.min(100, (sc / maxSentence) * 100) : 0;
                            const stPct = Number.isFinite(st) && maxStory > 0
                                ? Math.min(100, (st / maxStory) * 100) : 0;
                            const sentenceMeter = `
                                    <td class="col-sentence-count">
                                        <div class="stat-meter">
                                            <div class="stat-meter-track">
                                                ${scPct > 0
                                                    ? `<div class="stat-meter-fill" style="width:${scPct}%"><span class="stat-meter-num">${sentenceDisp}</span></div>`
                                                    : `<span class="stat-meter-num stat-meter-num--fallback">${sentenceDisp}</span>`}
                                            </div>
                                        </div>
                                    </td>`;
                            const storyMeter = `
                                    <td class="col-story-count">
                                        <div class="stat-meter">
                                            <div class="stat-meter-track">
                                                ${stPct > 0
                                                    ? `<div class="stat-meter-fill" style="width:${stPct}%"><span class="stat-meter-num">${storyDisp}</span></div>`
                                                    : `<span class="stat-meter-num stat-meter-num--fallback">${storyDisp}</span>`}
                                            </div>
                                        </div>
                                    </td>`;
                            return `
                                <tr class="substack-row" data-slug="${escapeHtml(s.slug)}">
                                    <td class="col-name">
                                        <span class="card-title">${escapeHtml(s.substackName)}</span>
                                    </td>
                                    <td class="col-author">
                                        <span class="card-author">${escapeHtml(s.authorName)}</span>
                                    </td>
                                    <td class="col-since">
                                        ${startYear ? `<span class="card-since">${startYear}</span>` : ''}
                                    </td>
                                    ${storyMeter}
                                    ${sentenceMeter}
                                    <td class="col-top-outlets">${outlets}</td>
                                    <td class="col-link">
                                        ${siteUrl
                                            ? `<a class="card-link" href="${escapeHtml(siteUrl)}" target="_blank" rel="noopener" onclick="event.stopPropagation()">Visit ↗</a>`
                                            : ''}
                                    </td>
                                </tr>`;
                        }).join('')}
                    </tbody>
                </table>`;

            // Wire row clicks → hash routing
            grid.querySelectorAll('.substack-row').forEach(row => {
                row.addEventListener('click', () => {
                    window.location.hash = row.dataset.slug;
                });
            });

        } catch(err) {
            document.getElementById('substacks-grid').innerHTML =
                `<div style="color:#c00;padding:20px">Error loading substacks: ${escapeHtml(String(err))}</div>`;
        } finally {
            overlay.classList.replace('loading-visible', 'loading-hidden');
        }
    }
}

/* ========================================
   DETAIL SITE
   ======================================== */

class DetailSite {
    constructor(slug) {
        this.slug         = slug;
        this.aborted      = false;
        this.rowCharts    = [];
        this.authorChart  = null;
        this.authorDimension = null;
        this.monthChart   = null;
        this.monthDimension = null;
        this.facts        = null;
        this.sentencesMap = new Map();
        this.highlight    = text => escapeHtml(text);
        window.site = this;
        this.getData();
    }

    teardown() {
        this.aborted = true;
        try { dc.deregisterAllCharts(); } catch(e) {}
        try { if (dc.chartRegistry) dc.chartRegistry.clear(); } catch(e) {}
    }

    async getData() {
        const overlay = document.getElementById('loading-overlay');
        overlay.classList.replace('loading-hidden', 'loading-visible');

        try {
            // Load all three sources in parallel
            const [substacks, rawStories, rawSentences] = await Promise.all([
                loadCsv('data/substacks.csv.gz'),
                loadCsv(`data/${this.slug}/stories.csv.gz`),
                loadCsv(`data/${this.slug}/sentences.csv.gz`)
            ]);

            if (this.aborted) return;

            // Find substack metadata
            const substack = substacks.find(s => s.slug === this.slug) || {};
            this.highlight = buildHighlighter(substack);

            // Update header
            const substackName = substack.substackName || this.slug;
            document.getElementById('header-title').textContent = substackName;
            const authorEl = document.getElementById('substack-author');
            if (authorEl) authorEl.textContent = substack.authorName || '';

            const siteUrl = (substack.customDomain && substack.customDomain.trim())
                ? substack.customDomain
                : (substack.substackUrl && substack.substackUrl.trim())
                    ? substack.substackUrl
                    : `https://${this.slug}.substack.com`;
            const siteLink = document.getElementById('substack-site-link');
            siteLink.href = siteUrl;
            siteLink.textContent = 'Visit ' + substackName + ' ↗';
            siteLink.style.display = '';

            // Build sentences map: storyId → sorted sentence rows
            for (const row of rawSentences) {
                const list = this.sentencesMap.get(row.storyId) || [];
                list.push({ sentenceIndex: parseInt(row.sentenceIndex, 10), sentence: row.sentence });
                this.sentencesMap.set(row.storyId, list);
            }
            for (const [, list] of this.sentencesMap) {
                list.sort((a, b) => a.sentenceIndex - b.sentenceIndex);
            }

            // Normalize story rows
            rawStories.forEach(s => {
                s.count = 1;
                s.date  = new Date(s.publishDate);
                if (!s.title) s.title = 'Link to story';
                s.authorArray = (s.authorList || '').split(',').map(a => a.trim()).filter(Boolean);
            });

            this.stories = rawStories;
            this.facts   = crossfilter(rawStories);
            dc.facts     = this.facts;

            // Show updated time from meta
            try {
                const meta = await fetch(`data/${this.slug}/stories.meta.json`, { cache: 'no-cache' })
                    .then(r => r.json());
                const gen = meta?.gz?.generated_at || meta?.csv?.generated_at;
                if (gen) {
                    const dt = new Date(gen);
                    const el = document.getElementById('updated-stories');
                    if (el) el.textContent = 'Updated ' +
                        dt.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) + ' · ' +
                        dt.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
                }
            } catch(e) { /* metadata optional */ }

            if (this.aborted) return;

            // Show detail view
            document.getElementById('home-view').style.display = 'none';
            document.getElementById('detail-view').style.display = '';

            this.setupCharts();
            dc.renderAll();
            this.refresh();

        } catch(err) {
            if (this.aborted) return;
            const list = document.getElementById('chart-list');
            if (list) list.innerHTML =
                `<div style="color:#c00;padding:20px">Error loading data for "${escapeHtml(this.slug)}": ${escapeHtml(String(err))}</div>`;
            document.getElementById('home-view').style.display = 'none';
            document.getElementById('detail-view').style.display = '';
        } finally {
            if (!this.aborted) overlay.classList.replace('loading-visible', 'loading-hidden');
        }
    }

    setupCharts() {
        // Clear existing dc registrations before rebuilding
        try { dc.deregisterAllCharts(); } catch(e) {}

        // Reset chart container HTML so charts don't stack on navigation
        document.getElementById('chart-publication').innerHTML = '';
        document.getElementById('chart-authors').innerHTML = '';
        document.getElementById('chart-center-column').innerHTML = '';
        document.getElementById('chart-month').innerHTML = '';

        const refresh = () => this.refresh();

        const pubChart = new RowChart(
            this.facts, 'publication', 180, 10000, refresh,
            'Media Outlet', null, '#chart-publication', true
        );

        this.authorDimension = this.facts.dimension(d => d.authorArray, true);
        const authorGroup    = this.authorDimension.group().reduceCount();
        const filteredAuthorGroup = RowChart.removeZeroes(authorGroup);
        this._buildAuthorChart(filteredAuthorGroup, refresh);

        const biasChart = new RowChart(
            this.facts, 'bias', 170, 20, refresh,
            'Political Orientation', null, '#chart-center-column'
        );
        const mediaTypeChart = new RowChart(
            this.facts, 'mediaOutletType', 170, 50, refresh,
            'Media Type', null, '#chart-center-column'
        );

        this.rowCharts = [pubChart, biasChart, mediaTypeChart];

        this.setupMonthChart();
        this.listStories();
    }

    setupMonthChart() {
        const dates = this.stories.map(s => s.date).filter(d => d instanceof Date && !isNaN(d));
        const minMonth = dates.length
            ? d3.timeMonth.floor(d3.min(dates))
            : new Date(new Date().getFullYear(), 0, 1);
        const maxMonth = d3.timeMonth.offset(d3.timeMonth.floor(new Date()), 1);

        this.monthDimension = this.facts.dimension(d => d3.timeMonth(d.date));
        this.monthGroup     = this.monthDimension.group().reduceCount();

        const syncMonthHeading = () => {
            const root = d3.select('#chart-month');
            let heading = root.select('.chart-month-heading');
            if (heading.empty()) {
                heading = root.insert('div', 'svg').attr('class', 'chart-month-heading');
            }
            heading.text('Citations per month');
        };

        const addDecorations = (chart) => {
            syncMonthHeading();
            const body   = chart.select('g.chart-body');
            const x      = chart.x();
            const height = chart.effectiveHeight();

            body.selectAll('.year-marker,.year-label').remove();
            const minYear = minMonth.getFullYear();
            const maxYear = maxMonth.getFullYear();
            const labelTop = 4;
            const markerTop = 20;
            for (let yr = minYear; yr <= maxYear; yr++) {
                const xPos = Math.max(0, x(d3.timeDay.offset(new Date(yr, 0, 1), -15)));
                if (xPos <= chart.effectiveWidth()) {
                    body.append('line')
                        .attr('class', 'year-marker')
                        .attr('x1', xPos).attr('x2', xPos)
                        .attr('y1', markerTop).attr('y2', height)
                        .attr('stroke', '#ccc').attr('stroke-width', 1)
                        .attr('stroke-dasharray', '3,3').style('pointer-events', 'none');
                    body.append('text')
                        .attr('class', 'year-label')
                        .attr('x', xPos + 4).attr('y', labelTop)
                        .attr('dominant-baseline', 'hanging')
                        .attr('font-size', 16).attr('font-weight', 500)
                        .attr('fill', '#000').style('pointer-events', 'none')
                        .text(yr);
                }
            }
        };

        this.monthChart = new dc.BarChart('#chart-month');
        this.monthChart
            .width(590).height(145)
            .dimension(this.monthDimension)
            .group(this.monthGroup)
            .x(d3.scaleTime().domain([minMonth, maxMonth]))
            .xUnits(d3.timeMonths)
            .elasticY(true)
            .centerBar(true)
            .colors(['#c6dbef'])
            .barPadding(0.1)
            .brushOn(true)
            .margins({ top: 12, right: 10, bottom: 20, left: 40 })
            .on('filtered', () => this.refresh())
            .on('postRender', addDecorations)
            .on('postRedraw',  addDecorations);

        this.monthChart.xAxis().tickFormat(d3.timeFormat('%b'));
        this.monthChart.yAxis().ticks(3);
    }

    _buildAuthorChart(filteredGroup, refresh) {
        const container = d3.select('#chart-authors');
        container.html('');

        const titleRow = container.append('div').attr('class', 'chart-title');
        titleRow.append('span').attr('class', 'chart-title-text').text('Author');
        titleRow.append('span').attr('class', 'chart-title-count').attr('id', 'chart-authors-count');

        const ROW_HEIGHT = 18;
        const MARGINS    = { top: 0, right: 10, bottom: 20, left: 10 };
        const maxItems   = 10000;

        const searchContainer = container.append('div').attr('class', 'chart-search-container');
        const searchInput = searchContainer.append('input')
            .attr('type', 'text').attr('class', 'chart-search')
            .attr('placeholder', 'Find an author').attr('spellcheck', 'false');
        searchContainer.append('span').attr('class', 'chart-search-icon').html('⌕');
        const clearBtn = searchContainer.append('button')
            .attr('class', 'chart-search-clear').attr('type', 'button').text('✕');
        const dropdown = searchContainer.append('div').attr('class', 'chart-search-dropdown');
        let selectedIndex = -1;

        const getAllItems = () => filteredGroup.top(Infinity);

        const renderDropdown = (term) => {
            if (!term) { dropdown.style('display', 'none'); return; }
            const matches = getAllItems()
                .filter(d => d.key.toLowerCase().includes(term.toLowerCase()))
                .slice(0, 12);
            if (!matches.length) { dropdown.style('display', 'none'); return; }
            dropdown.html('');
            matches.forEach((d, i) => {
                dropdown.append('div')
                    .attr('class', 'chart-search-item' + (i === selectedIndex ? ' selected' : ''))
                    .attr('data-value', d.key)
                    .html(`<span class="item-name">${escapeHtml(d.key)}</span><span class="item-count">${d.value.toLocaleString()}</span>`);
            });
            dropdown.style('display', 'block');
            dropdown.selectAll('.chart-search-item').on('mousedown', function(e) {
                e.preventDefault();
                selectAuthor(d3.select(this).attr('data-value'));
            });
        };

        const selectAuthor = (value) => {
            if (this.authorChart) { this.authorChart.filter(value); dc.redrawAll(); refresh(); }
            searchInput.property('value', value);
            searchInput.classed('has-selection', true);
            searchContainer.classed('has-selection', true);
            dropdown.style('display', 'none');
            selectedIndex = -1;
        };

        searchInput.on('input', function() {
            searchInput.classed('has-selection', false);
            searchContainer.classed('has-selection', false);
            selectedIndex = -1;
            renderDropdown(this.value);
        });

        searchInput.on('keydown', function(event) {
            const items = dropdown.selectAll('.chart-search-item');
            const count = items.size();
            if (event.key === 'ArrowDown') { event.preventDefault(); selectedIndex = Math.min(selectedIndex + 1, count - 1); items.classed('selected', (d, i) => i === selectedIndex); }
            else if (event.key === 'ArrowUp') { event.preventDefault(); selectedIndex = Math.max(selectedIndex - 1, 0); items.classed('selected', (d, i) => i === selectedIndex); }
            else if (event.key === 'Enter' && selectedIndex >= 0) { event.preventDefault(); const s = items.filter((d, i) => i === selectedIndex); if (!s.empty()) selectAuthor(s.attr('data-value')); }
            else if (event.key === 'Escape') { dropdown.style('display', 'none'); selectedIndex = -1; }
        });

        searchInput.on('blur', () => setTimeout(() => dropdown.style('display', 'none'), 150));

        clearBtn.on('click', () => {
            if (searchInput.classed('has-selection') && this.authorChart) {
                this.authorChart.filter(searchInput.property('value'));
                dc.redrawAll(); refresh();
            }
            searchInput.property('value', '');
            searchInput.classed('has-selection', false);
            searchContainer.classed('has-selection', false);
            dropdown.style('display', 'none');
            selectedIndex = -1;
        });

        this._clearAuthorSearch = () => {
            searchInput.property('value', '');
            searchInput.classed('has-selection', false);
            searchContainer.classed('has-selection', false);
            dropdown.style('display', 'none');
        };

        container.append('div').attr('id', 'chart-authors-content').attr('class', 'chart-scroll');

        this.authorChart = dc.rowChart('#chart-authors-content')
            .dimension(this.authorDimension)
            .group(filteredGroup)
            .data(d => d.top(maxItems))
            .width(180)
            .height(maxItems * ROW_HEIGHT + MARGINS.top + MARGINS.bottom)
            .fixedBarHeight(ROW_HEIGHT)
            .margins(MARGINS)
            .elasticX(true)
            .colors(['#c6dbef'])
            .label(d => `${d.key}  (${d.value.toLocaleString()})`)
            .labelOffsetX(5)
            .on('pretransition', chart => {
                chart.selectAll('g.axis').remove();
                chart.selectAll('path.domain').remove();
                chart.selectAll('.grid-line').remove();
                const filters = chart.filters();
                chart.selectAll('g.row rect').each(function(d) {
                    d3.select(this)
                        .attr('stroke', filters.includes(d.key) ? '#333' : null)
                        .attr('stroke-width', filters.includes(d.key) ? 2 : null);
                });
            })
            .on('filtered', () => refresh());

        this.authorChart.xAxis().ticks(0).tickSize(0).tickFormat(() => '');

        const adjustHeight = () => {
            const visible = filteredGroup.top(maxItems).length;
            this.authorChart.height(Math.max(1, visible) * (ROW_HEIGHT + 2) + MARGINS.top + MARGINS.bottom);
        };
        this.authorChart.on('preRender', adjustHeight);
        this.authorChart.on('preRedraw', adjustHeight);

        const countEl = d3.select('#chart-authors-count');
        const updateCount = () => {
            const filters = this.authorChart.filters();
            countEl.text(filters && filters.length > 0
                ? filters.length.toLocaleString()
                : filteredGroup.top(maxItems).length.toLocaleString());
        };
        this.authorChart.on('postRender', updateCount);
        this.authorChart.on('postRedraw', updateCount);
    }

    refresh() {
        const filterTypes = [];

        this.rowCharts.forEach(rc => {
            const f = rc.chart.filters();
            if (f.length) filterTypes.push({ name: rc.title, filters: f });
        });

        if (this.authorChart) {
            const af = this.authorChart.filters() || [];
            if (af.length) filterTypes.push({ name: 'Author', filters: af });
        }

        if (this.monthDimension) {
            const rng = this.monthDimension.currentFilter();
            if (rng && rng[0] && rng[1]) {
                const fmt = d3.timeFormat('%b %Y');
                filterTypes.push({ name: 'Month', filters: [`${fmt(rng[0])} – ${fmt(rng[1])}`] });
            }
        }

        const hasFilters      = filterTypes.length > 0;
        const filteredStories = this.facts.allFiltered();
        const storyCount      = filteredStories.length;
        const pubSet          = new Set(filteredStories.map(s => s.publication));
        const pubCount        = pubSet.size;
        const singlePub       = pubCount === 1 ? [...pubSet][0] : null;

        renderMenuInfo(storyCount, hasFilters, pubCount, singlePub);
        renderFiltersContainer(filterTypes);

        d3.selectAll('.filter-value-badge').on('click', (event) => {
            event.stopPropagation();
            const el         = d3.select(event.currentTarget);
            const filterName = el.attr('data-filter-name');
            const filterVal  = el.attr('data-filter-value');

            if (filterName === 'Author') {
                if (this.authorChart) this.authorChart.filter(filterVal);
                if (this._clearAuthorSearch) this._clearAuthorSearch();
            } else if (filterName === 'Month') {
                if (this.monthChart) this.monthChart.filterAll();
            } else {
                const rc = this.rowCharts.find(r => r.title === filterName);
                if (rc) {
                    rc.chart.filter(filterVal);
                    if (filterName === 'Media Outlet' && rc._clearSearch) rc._clearSearch();
                }
            }
            dc.redrawAll();
            this.refresh();
        });

        d3.select('#clear-filters').on('click', () => {
            dc.filterAll();
            this.rowCharts.forEach(rc => { if (rc._clearSearch) rc._clearSearch(); });
            if (this._clearAuthorSearch) this._clearAuthorSearch();
            dc.redrawAll();
            this.refresh();
        });

        d3.select('#download-csv').on('click', () => {
            downloadCsv(generateCsv(filteredStories), generateFilename(this.slug));
        });

        dc.redrawAll();
        scrollToTop('#chart-publication-content');
        scrollToTop('#chart-authors-content');
        scrollToTop('#chart-list');
        this.listStories();
    }

    listStories() {
        renderStories(this.facts.allFiltered(), this.sentencesMap, this.highlight, '#chart-list');
    }
}

/* ========================================
   ROUTING
   ======================================== */

let currentSite = null;

function getSlug() {
    const hash = window.location.hash;
    if (!hash || hash === '#') return null;
    return hash.slice(1);
}

function route() {
    const slug = getSlug();

    if (currentSite) {
        currentSite.teardown();
        currentSite = null;
    }

    if (slug) {
        currentSite = new DetailSite(slug);
    } else {
        new HomeView().render();
    }
}

document.addEventListener('DOMContentLoaded', route);
window.addEventListener('hashchange', route);
