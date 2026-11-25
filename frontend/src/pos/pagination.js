/**
 * =============================================================================
 * LIMRA ENTERPRISE POS — REUSABLE PAGINATION COMPONENT (pos/pagination.js)
 * =============================================================================
 * Supports 10 / 25 / 50 / 100 rows per page and Loyverse-style "Page X of Y"
 * navigation controls for Customers, Receipts, Item List, and Inventory History.
 */

export class PaginationController {
  constructor(options = {}) {
    this.page = Math.max(1, Number(options.initialPage || 1));
    this.pageSize = Number(options.pageSize || options.initialPageSize || 25);
    this.totalCount = Number(options.totalCount || 0);
    this.pageSizeOptions = options.pageSizeOptions || [10, 25, 50, 100];
    this.onChange = typeof options.onChange === 'function' ? options.onChange : null;
  }

  get totalPages() {
    return Math.max(1, Math.ceil(this.totalCount / Math.max(1, this.pageSize)));
  }

  setTotal(count) {
    this.totalCount = Math.max(0, Number(count) || 0);
    if (this.page > this.totalPages) this.page = this.totalPages;
    if (this.page < 1) this.page = 1;
    return this;
  }

  setPage(page) {
    this.page = Math.min(this.totalPages, Math.max(1, Number(page) || 1));
    return this;
  }

  slice(items = []) {
    const list = Array.isArray(items) ? items : [];
    this.setTotal(list.length);
    const startIdx = (this.page - 1) * this.pageSize;
    return list.slice(startIdx, startIdx + this.pageSize);
  }

  paginate(items = []) {
    const list = Array.isArray(items) ? items : [];
    const totalCount = list.length;
    this.totalCount = totalCount;
    const totalPages = Math.max(1, Math.ceil(totalCount / this.pageSize));
    if (this.page > totalPages) this.page = totalPages;
    if (this.page < 1) this.page = 1;
    const startIdx = (this.page - 1) * this.pageSize;
    const endIdx = Math.min(startIdx + this.pageSize, totalCount);
    return {
      rows: list.slice(startIdx, endIdx),
      page: this.page,
      pageSize: this.pageSize,
      totalCount,
      totalPages,
      startNum: totalCount === 0 ? 0 : startIdx + 1,
      endNum: endIdx
    };
  }

  renderControls(containerOrId, metaOrCb, onPageChange = null) {
    const el = typeof containerOrId === 'string'
      ? (typeof document !== 'undefined' ? document.getElementById(containerOrId) : null)
      : containerOrId;
    if (!el) return;

    let cb = onPageChange || this.onChange;
    let meta = metaOrCb;
    if (typeof metaOrCb === 'function' || !metaOrCb) {
      if (typeof metaOrCb === 'function') cb = metaOrCb;
      const totalPages = this.totalPages;
      const startIdx = (this.page - 1) * this.pageSize;
      const endNum = Math.min(startIdx + this.pageSize, this.totalCount);
      meta = {
        page: this.page,
        pageSize: this.pageSize,
        totalCount: this.totalCount,
        totalPages,
        startNum: this.totalCount === 0 ? 0 : startIdx + 1,
        endNum
      };
    }
    const { page, pageSize, totalCount, totalPages, startNum, endNum } = meta;

    const maxBtns = 5;
    let startP = Math.max(1, page - 2);
    let endP = Math.min(totalPages, startP + maxBtns - 1);
    if (endP - startP + 1 < maxBtns) {
      startP = Math.max(1, endP - maxBtns + 1);
    }

    let pageButtons = '';
    if (startP > 1) {
      pageButtons += `<button type="button" class="adm-page-btn ent-pg-btn" data-page="1">1</button>`;
      if (startP > 2) pageButtons += `<span class="ent-pg-ellipsis">…</span>`;
    }
    for (let p = startP; p <= endP; p++) {
      pageButtons += `<button type="button" class="adm-page-btn ent-pg-btn ${p === page ? 'active' : ''}" data-page="${p}">${p}</button>`;
    }
    if (endP < totalPages) {
      if (endP < totalPages - 1) pageButtons += `<span class="ent-pg-ellipsis">…</span>`;
      pageButtons += `<button type="button" class="adm-page-btn ent-pg-btn" data-page="${totalPages}">${totalPages}</button>`;
    }

    el.innerHTML = `
      <div class="ent-pagination-bar">
        <div class="ent-pagination-info">
          Showing <strong>${startNum}–${endNum}</strong> of <strong>${totalCount}</strong>
          <span class="ent-pagination-sep">·</span>
          <span>Page <strong>${page}</strong> of <strong>${totalPages}</strong></span>
        </div>
        <div class="ent-pagination-controls">
          <label class="ent-pagination-size-label">
            Rows:
            <select class="adm-select ent-pg-size-select">
              ${this.pageSizeOptions.map(sz => `<option value="${sz}" ${sz === pageSize ? 'selected' : ''}>${sz}</option>`).join('')}
            </select>
          </label>
          <div class="adm-pagination ent-pg-btns">
            <button type="button" class="adm-page-btn ent-pg-btn" data-page="${page - 1}" ${page <= 1 ? 'disabled' : ''} title="Previous Page">‹</button>
            ${pageButtons}
            <button type="button" class="adm-page-btn ent-pg-btn" data-page="${page + 1}" ${page >= totalPages ? 'disabled' : ''} title="Next Page">›</button>
          </div>
        </div>
      </div>
    `;

    el.querySelectorAll('.ent-pg-btn:not([disabled])').forEach(btn => {
      btn.addEventListener('click', () => {
        const target = Number(btn.dataset.page);
        if (target >= 1 && target <= totalPages && target !== this.page) {
          this.page = target;
          if (typeof cb === 'function') cb(this.page, this.pageSize);
        }
      });
    });

    el.querySelector('.ent-pg-size-select')?.addEventListener('change', (e) => {
      const nextSize = Number(e.target.value) || 25;
      this.pageSize = nextSize;
      this.page = 1;
      if (typeof cb === 'function') cb(this.page, this.pageSize);
    });
  }
}

export function createPagination(options = {}) {
  return new PaginationController(options);
}
