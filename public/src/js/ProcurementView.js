import confirmAction, { notifyAlert, pickAssignee, captureSignature } from "./ConfirmDialog.js";
import { bindBackdropClose } from "./OverlayDismiss.js";
import { renderActivityChanges } from "./ActivityChanges.js?v=101";
import Pagination from "./Pagination.js";
import { fetchAssignees } from "./API.js";
import DownloadOptions from "./DownloadOptions.js?v=2";
import Loading from "./Loading.js";
import { getLeadTimeMonths } from "./Settings.js";

const STATUS = {
  pending: { label: "Dept. head", tone: "orange" },
  dept_noted: { label: "Procurement check", tone: "blue" },
  procurement_checked: { label: "Branch manager", tone: "orange" },
  approved: { label: "Approved · print RS", tone: "green" },
  denied: { label: "Denied", tone: "red" },
  stock_entered: { label: "Stock entered", tone: "blue" },
};

const HISTORY_BADGES = {
  procurement_submitted: { label: "Submitted", tone: "blue" },
  procurement_dept_noted: { label: "Noted", tone: "blue" },
  procurement_checked: { label: "Checked", tone: "blue" },
  procurement_approved: { label: "Approved", tone: "green" },
  procurement_printed: { label: "Printed", tone: "green" },
  procurement_denied: { label: "Denied", tone: "red" },
  procurement_stock_entered: { label: "Stock in", tone: "green" },
  procurement_edited: { label: "Edited", tone: "blue" },
  procurement_resubmitted: { label: "Resubmitted", tone: "orange" },
  procurement_returned: { label: "Returned", tone: "orange" },
  procurement_deleted: { label: "Deleted", tone: "red" },
};

const NEXT_STEP = {
  pending: {
    action: "Note this request",
    nextLabel: "who in procurement should check it next",
    confirm: "Note and send",
  },
  dept_noted: {
    action: "Mark this request as checked",
    nextLabel: "which branch manager should approve it next",
    confirm: "Check and send",
  },
  procurement_checked: {
    action: "Approve this request",
    confirm: "Approve",
    signatureOnly: true,
  },
};

const DOCUMENT_EXTENSIONS = ["pdf", "png", "jpg", "jpeg", "webp", "doc", "docx", "xls", "xlsx"];
const DOCUMENT_MAX_BYTES = 10 * 1024 * 1024;

class ProcurementView {
  constructor() {
    this.requests = [];
    this.selectedId = null;
    this.detail = null;
    this.statusFilter = "all";
    this.search = "";
    this.searchTimer = null;
    this.requestedOnly = false;
    this.manualItems = [];
    this.manualQtys = {};
    this.manualSearch = "";
    this.manualAttachmentDataUrl = null;
    this.manualDocuments = [];
    this.showAllItems = false;
    this.deniedDraftByLine = {};
    this.deniedDraftByItem = {};
    this.people = [];
    this.canEdit = document.body.dataset.canProcurementAdd === "true"
      || document.body.dataset.canProcurementEdit === "true";
    this.canDelete = document.body.dataset.canProcurementDelete === "true";
    this.canManageUsers = document.body.dataset.canManageUsers === "true";
    this.userId = Number(document.body.dataset.userId || 0);
    this.pagination = new Pagination({
      pageSize: 10,
      onPageChange: () => this.renderList(),
    });
  }

  async setApp() {
    this.root = document.querySelector(".procurement-page:not(.issuance-page)");
    if (!this.root) return;
    this.tbody = document.getElementById("procurementTableBody");
    this.detailEl = document.getElementById("procurementDetail");
    this.detailOverlay = document.getElementById("procurementDetailOverlay");
    this.pagination.setContainer(document.getElementById("procurementPagination"));
    this.closeDeny();
    this.closeStock();
    this.closeManual();
    this.closeHistory();
    this.hideDetail();
    const requestId = Number(new URLSearchParams(window.location.search).get("request"));
    if (requestId) this.selectedId = requestId;
    this.bindEvents();
    await Promise.all([this.loadPeople(), this.loadRequests()]);
  }

  async loadPeople() {
    this.people = await fetchAssignees();
    this.fillAssigneeSelect(document.getElementById("procurementManualAssignee"));
  }

  fillAssigneeSelect(select, selectedId = "") {
    if (!select) return;
    const options = this.people.map((person) => {
      const bits = [person.role, person.department].filter(Boolean).join(" · ");
      const label = bits ? `${person.name} — ${bits}` : person.name;
      const selected = String(person.id) === String(selectedId) ? " selected" : "";
      return `<option value="${person.id}"${selected}>${this.escape(label)}</option>`;
    }).join("");
    select.innerHTML = `<option value="">Select a person…</option>${options}`;
  }

  async chooseNextPerson({ title, message, confirmLabel, requireSignature = true }) {
    if (!this.people.length) await this.loadPeople();
    if (!this.people.length) {
      notifyAlert("Could not load people to send this request to.");
      return null;
    }
    return pickAssignee({
      title,
      message,
      people: this.people,
      confirmLabel,
      requireSignature,
    });
  }

  bindEvents() {
    document.getElementById("procurementSummary")?.addEventListener("click", (e) => {
      const card = e.target.closest("[data-status]");
      if (card) this.setStatusFilter(card.dataset.status);
    });

    document.getElementById("procurementSearch")?.addEventListener("input", (e) => {
      clearTimeout(this.searchTimer);
      this.searchTimer = setTimeout(() => {
        this.search = e.target.value.trim().toLowerCase();
        this.pagination.reset();
        this.renderList();
      }, 250);
    });

    this.tbody?.addEventListener("click", (e) => {
      const row = e.target.closest("tr[data-id]");
      if (row) this.selectRequest(Number(row.dataset.id));
    });

    document.getElementById("procurementDetailClose")?.addEventListener("click", () => this.hideDetail());
    bindBackdropClose(this.detailOverlay, () => this.hideDetail());

    document.getElementById("procurementDownloadBtn")?.addEventListener("click", () => this.exportReport());
    document.getElementById("procurementManualBtn")?.addEventListener("click", () => this.openManual());
    document.getElementById("procurementManualCancel")?.addEventListener("click", () => this.closeManual());
    document.getElementById("procurementManualConfirm")?.addEventListener("click", () => this.submitManual());
    document.getElementById("procurementManualAttachmentPick")?.addEventListener("click", () => {
      document.getElementById("procurementManualAttachment")?.click();
    });
    document.getElementById("procurementManualAttachment")?.addEventListener("change", (e) => this.onManualAttachmentChange(e));
    document.getElementById("procurementManualAttachmentClear")?.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.clearManualAttachment();
    });
    document.getElementById("procurementManualDocumentsPick")?.addEventListener("click", () => {
      document.getElementById("procurementManualDocuments")?.click();
    });
    document.getElementById("procurementManualDocuments")?.addEventListener("change", (e) => {
      this.addManualDocuments(e.target.files);
      e.target.value = "";
    });
    document.getElementById("procurementManualDocumentsList")?.addEventListener("click", (e) => {
      const btn = e.target.closest("[data-remove-doc]");
      if (!btn) return;
      this.manualDocuments.splice(Number(btn.dataset.removeDoc), 1);
      this.renderManualDocuments();
    });
    document.getElementById("procurementManualFillRop")?.addEventListener("click", () => this.fillManualByMode("missing-rop"));
    document.getElementById("procurementManualFillProcurement")?.addEventListener("click", () => this.fillManualByMode("procurement"));
    document.getElementById("procurementManualClearAll")?.addEventListener("click", () => this.clearManualQtys());
    document.getElementById("procurementManualSearch")?.addEventListener("input", (e) => {
      this.manualSearch = e.target.value.trim().toLowerCase();
      this.renderManualLines();
    });
    document.getElementById("procurementManualBody")?.addEventListener("input", (e) => {
      const input = e.target.closest("input[data-item-id]");
      if (!input) return;
      const id = Number(input.dataset.itemId);
      const qty = Math.max(0, Math.floor(Number(input.value) || 0));
      if (qty > 0) this.manualQtys[id] = qty;
      else delete this.manualQtys[id];
      this.updateManualHint();
    });

    document.getElementById("procurementDenyCancel")?.addEventListener("click", () => this.closeDeny());
    document.getElementById("procurementDenyConfirm")?.addEventListener("click", () => this.submitDeny());
    document.getElementById("procurementStockCancel")?.addEventListener("click", () => this.closeStock());
    document.getElementById("procurementStockConfirm")?.addEventListener("click", () => this.submitStock());
    document.getElementById("procurementHistoryClose")?.addEventListener("click", () => this.closeHistory());

    bindBackdropClose(document.getElementById("procurementDenyOverlay"), () => this.closeDeny());
    bindBackdropClose(document.getElementById("procurementStockOverlay"), () => this.closeStock());
    bindBackdropClose(document.getElementById("procurementManualOverlay"), () => this.closeManual());
    bindBackdropClose(document.getElementById("procurementHistoryOverlay"), () => this.closeHistory());

    document.addEventListener("keydown", (e) => {
      if (e.key !== "Escape") return;
      if (document.getElementById("procurementHistoryOverlay")?.classList.contains("is-open")) {
        this.closeHistory();
        return;
      }
      if (document.getElementById("procurementDenyOverlay")?.classList.contains("is-open")) {
        this.closeDeny();
        return;
      }
      if (document.getElementById("procurementStockOverlay")?.classList.contains("is-open")) {
        this.closeStock();
        return;
      }
      if (document.getElementById("procurementManualOverlay")?.classList.contains("is-open")) {
        this.closeManual();
        return;
      }
      this.hideDetail();
    });
  }

  setStatusFilter(status) {
    this.statusFilter = status || "all";
    document.querySelectorAll("#procurementSummary [data-status]").forEach((el) => {
      el.classList.toggle("is-active", el.dataset.status === this.statusFilter);
    });
    this.pagination.reset();
    this.renderKpis();
    this.renderList();
  }

  filtered() {
    return this.requests.filter((row) => {
      if (this.statusFilter !== "all" && row.status !== this.statusFilter) return false;
      if (!this.search) return true;
      const haystack = [
        row.id,
        row.rs_number,
        row.original_filename,
        row.source,
        row.status,
        row.uploaded_by,
        row.assigned_to?.name,
        row.purpose,
      ].join(" ").toLowerCase();
      return haystack.includes(this.search);
    });
  }

  async refreshLive() {
    if (!document.querySelector(".procurement-page")) return;
    await this.loadRequests();
  }

  async loadRequests() {
    try {
      const res = await fetch("/api/procurement-requests");
      const data = await res.json();
      this.requests = Array.isArray(data.requests) ? data.requests : [];
      this.renderKpis();
      this.renderList();
      if (this.selectedId) await this.selectRequest(this.selectedId);
    } catch (err) {
      console.error(err);
      if (this.tbody) {
        this.tbody.innerHTML = `<tr><td colspan="8" class="users-empty">Unable to load procurement requests.</td></tr>`;
      }
    }
  }

  renderKpis() {
    const set = (id, value) => {
      const el = document.getElementById(id);
      if (el) el.textContent = String(value);
    };
    set("procurementKpiTotal", this.requests.length);
    set("procurementKpiPending", this.requests.filter((r) => r.status === "pending").length);
    set("procurementKpiChecked", this.requests.filter((r) => r.status === "dept_noted").length);
    set("procurementKpiManager", this.requests.filter((r) => r.status === "procurement_checked").length);
    set("procurementKpiApproved", this.requests.filter((r) => r.status === "approved").length);
    set("procurementKpiDenied", this.requests.filter((r) => r.status === "denied").length);
    set("procurementKpiStockEntered", this.requests.filter((r) => r.status === "stock_entered").length);
  }

  renderList() {
    const rows = this.filtered();
    if (!this.tbody) return;
    if (!rows.length) {
      this.tbody.innerHTML = `<tr><td colspan="8" class="users-empty">No procurement requests match this view. Add a request or send one from Forecasting.</td></tr>`;
      this.pagination.renderControls({ totalItems: 0, totalPages: 1 });
      return;
    }

    const page = this.pagination.getSlice(rows);
    this.tbody.innerHTML = page.items.map((row) => {
      const badge = STATUS[row.status] || STATUS.pending;
      const selected = row.id === this.selectedId ? " is-selected" : "";
      return `<tr data-id="${row.id}" class="${selected}">
        <td><strong>${this.escape(row.rs_number || `#${row.id}`)}</strong></td>
        <td>${this.escape(row.original_filename || row.source || "Forecast")}</td>
        <td><span class="dashboard-activity__badge dashboard-activity__badge--${badge.tone}">${badge.label}</span></td>
        <td>${this.escape(row.assigned_to?.name || "—")}</td>
        <td>${row.line_count ?? 0}</td>
        <td>${row.total_requested ?? 0}</td>
        <td>${this.escape(row.uploaded_by || "—")}</td>
        <td>${this.formatWhen(row.created_at)}</td>
      </tr>`;
    }).join("");

    this.pagination.renderControls({
      totalItems: page.totalItems,
      totalPages: page.totalPages,
      startIndex: page.startIndex,
      endIndex: page.endIndex,
    });
  }

  hideDetail() {
    this.selectedId = null;
    this.detail = null;
    this.requestedOnly = false;
    this.showAllItems = false;
    this.deniedDraftByLine = {};
    this.deniedDraftByItem = {};
    this.toggleOverlay("procurementDetailOverlay", false);
    const footer = document.getElementById("procurementDetailFooter");
    if (footer) {
      footer.hidden = true;
      footer.innerHTML = "";
    }
    const badgeEl = document.getElementById("procurementDetailBadge");
    if (badgeEl) {
      badgeEl.hidden = true;
      badgeEl.textContent = "";
    }
    this.renderList();
  }

  async selectRequest(id) {
    this.showAllItems = false;
    this.deniedDraftByLine = {};
    this.deniedDraftByItem = {};
    this.selectedId = id;
    this.requestedOnly = false;
    this.renderList();
    try {
      const detailRes = await fetch(`/api/procurement-requests/${id}`);
      const detailData = await detailRes.json();
      this.detail = detailData.request || null;
      this.renderDetail();
    } catch (err) {
      console.error(err);
      if (this.detailEl) {
        this.detailEl.innerHTML = `<p class="users-empty">Unable to load this request.</p>`;
      }
      this.toggleOverlay("procurementDetailOverlay", true);
    }
  }

  detailLines() {
    const items = this.detail?.items || [];
    if (!this.requestedOnly) return items;
    return items.filter((line) => {
      const requested = Number(line.requested_qty) > 0;
      const applied = line.applied_qty != null && Number(line.applied_qty) > 0;
      return requested || applied;
    });
  }

  renderDetail() {
    const req = this.detail;
    if (!req || !this.detailEl) {
      this.hideDetail();
      return;
    }

    const badge = STATUS[req.status] || STATUS.pending;
    const pending = req.status === "pending";
    const inWorkflow = ["pending", "dept_noted", "procurement_checked"].includes(req.status);
    const approved = req.status === "approved";
    const denied = req.status === "denied";
    const allItems = req.items || [];
    const items = this.detailLines();
    const hiddenCount = Math.max(0, allItems.length - items.length);

    const title = document.getElementById("procurementDetailTitle");
    const meta = document.getElementById("procurementDetailMeta");
    const badgeEl = document.getElementById("procurementDetailBadge");
    const footer = document.getElementById("procurementDetailFooter");
    if (title) title.textContent = req.rs_number || `Request #${req.id}`;
    if (badgeEl) {
      badgeEl.hidden = false;
      badgeEl.className = `dashboard-activity__badge dashboard-activity__badge--${badge.tone}`;
      badgeEl.textContent = badge.label;
    }
    if (meta) {
      const source = this.escape(req.original_filename || req.source || "Forecast");
      const by = this.escape(req.uploaded_by || "Unknown");
      const waiting = req.assigned_to?.name
        ? `<span class="procurement-detail-meta__sep">·</span><span class="procurement-detail-meta__chip">Waiting on ${this.escape(req.assigned_to.name)}</span>`
        : "";
      meta.innerHTML = `
        <span class="procurement-detail-meta__chip">${source}</span>
        <span class="procurement-detail-meta__sep">·</span>
        <span class="procurement-detail-meta__chip">Requested by ${by}</span>
        ${waiting}
      `;
    }

    const reason = req.rejection_reason
      ? `<div class="procurement-note procurement-note--danger"><strong>Rejection reason</strong><p>${this.escape(req.rejection_reason)}</p></div>`
      : "";
    const previous = req.previous_rejection_reason
      ? `<div class="procurement-note"><strong>Previous rejection</strong><p>${this.escape(req.previous_rejection_reason)}</p></div>`
      : "";
    const unmatched = req.unmatched_count
      ? `<p class="procurement-warning">${req.unmatched_count} line(s) are not linked to inventory items.</p>`
      : "";
    const slipMeta = `
      <div class="procurement-slip-meta">
        <div><strong>To</strong><span>${this.escape(req.destination || "—")}</span></div>
        <div><strong>Date needed</strong><span>${this.escape(req.date_needed || "—")}</span></div>
        <div class="procurement-slip-meta__wide"><strong>Purpose</strong><span>${this.escape(req.purpose || "—")}</span></div>
      </div>`;

    const editingDenied = denied && this.canEdit;
    const editableLines = editingDenied && this.showAllItems
      ? this.allItemLines(req)
      : items;

    const itemRows = editableLines.map((line) => {
      const isNew = !line.id;
      const draftedQty = line.id
        ? this.deniedDraftByLine[line.id]
        : this.deniedDraftByItem[line.item_id];
      const qtyValue = draftedQty != null ? draftedQty : line.requested_qty;
      const qtyControl = editingDenied
        ? `<input type="number" min="0" class="procurement-qty-input" ${
            isNew
              ? `data-item-id="${line.item_id}"`
              : `data-line-id="${line.id}"`
          } value="${qtyValue}">`
        : String(line.requested_qty);
      const applied = line.applied_qty == null ? "—" : String(line.applied_qty);
      const match = line.matched === false ? ` <span class="procurement-unmatched">Unmatched</span>` : "";
      const size = line.size ? `<span class="procurement-detail-size">${this.escape(line.size)}</span>` : "";
      return `<tr>
        <td class="procurement-detail-code">${this.escape(line.item_code || "—")}</td>
        <td><span class="procurement-detail-item">${this.escape(line.title)}</span>${match}${size}</td>
        <td class="num">${line.current_qty ?? "—"}</td>
        <td class="num">${line.need_3m ?? "—"}</td>
        <td class="num">${qtyControl}</td>
        <td class="num">${applied}</td>
      </tr>`;
    }).join("");

    const step = NEXT_STEP[req.status];
    const reviewBtns = inWorkflow && req.can_act && step ? `
      <button type="button" class="confirm-modal__btn confirm-modal__btn--primary" data-action="approve">${this.escape(step.confirm)}</button>
      <button type="button" class="confirm-modal__btn confirm-modal__btn--danger" data-action="deny">Deny</button>
    ` : "";

    const printBtns = (approved || req.status === "stock_entered") && req.can_print ? `
      <button type="button" class="confirm-modal__btn confirm-modal__btn--primary" data-action="print">Print RS slip</button>
      ${approved ? `<button type="button" class="confirm-modal__btn confirm-modal__btn--ghost" data-action="stock">Stock entry</button>` : ""}
    ` : "";

    const returnTarget = req.return_to;
    const returnBtn = denied && req.can_return_to_previous && returnTarget
      ? `<button type="button" class="confirm-modal__btn confirm-modal__btn--ghost" data-action="return-previous">Send back to ${this.escape(returnTarget.name || returnTarget.label || "previous checker")}</button>`
      : "";

    const deniedBtns = denied && this.canEdit ? `
      <button type="button" class="confirm-modal__btn confirm-modal__btn--primary" data-action="resubmit">Resubmit to dept. head</button>
    ` : "";

    const canDelete = this.canDeleteRequest(req);
    const deleteBtn = (pending || denied) && canDelete
      ? `<button type="button" class="confirm-modal__btn ${denied ? "confirm-modal__btn--danger" : "confirm-modal__btn--ghost"}" data-action="delete">Delete</button>`
      : "";

    const actions = `${reviewBtns}${printBtns}${deniedBtns}${returnBtn}${deleteBtn}`;
    if (footer) {
      footer.hidden = !actions;
      footer.innerHTML = actions
        ? `<div class="procurement-detail-modal__actions">${actions}</div>`
        : "";
      footer.querySelectorAll("[data-action]").forEach((btn) => {
        btn.addEventListener("click", () => this.onAction(btn.dataset.action));
      });
    }

    const emptyMessage = editingDenied && this.showAllItems
      ? (this._loadingManualItems ? "Loading inventory items…" : "No inventory items to add.")
      : this.requestedOnly
        ? "No lines with requested or applied quantity."
        : "No lines";

    if (editingDenied && this.showAllItems) {
      void this.ensureManualItemsLoaded();
    }

    const shownCount = editableLines.length;
    const toolbarToggle = editingDenied
      ? `<label class="procurement-mine-toggle" title="Show every inventory item so new lines can be added">
          <span class="procurement-mine-toggle__label">All items</span>
          <input type="checkbox" id="procurementShowAllItems" ${this.showAllItems ? "checked" : ""} />
          <span class="procurement-mine-toggle__switch" aria-hidden="true"></span>
        </label>`
      : `<label class="procurement-mine-toggle" title="Show only lines with requested or applied quantity">
          <span class="procurement-mine-toggle__label">Requested / Applied</span>
          <input type="checkbox" id="procurementRequestedOnly" ${this.requestedOnly ? "checked" : ""} />
          <span class="procurement-mine-toggle__switch" aria-hidden="true"></span>
        </label>`;
    const toolbarHint = editingDenied && this.showAllItems
      ? `${shownCount} inventory item${shownCount === 1 ? "" : "s"}`
      : `${items.length} shown${hiddenCount ? ` · ${hiddenCount} hidden` : ""} of ${allItems.length}`;

    const attachmentBlock = req.attachment_url
      ? `<div class="procurement-detail-attachment">
          <strong>Attachment</strong>
          <a href="${this.escape(req.attachment_url)}" target="_blank" rel="noopener">
            <img src="${this.escape(req.attachment_url)}" alt="Request attachment" />
          </a>
        </div>`
      : "";

    const documents = req.documents || [];
    const documentRows = documents.map((doc) => {
      const by = [doc.uploaded_by, doc.created_at ? new Date(doc.created_at).toLocaleDateString() : ""]
        .filter(Boolean).join(" · ");
      return `<li class="procurement-doc-list__item">
        <span class="procurement-doc-list__ext">${this.escape(doc.extension)}</span>
        <a class="procurement-doc-list__name" href="${this.escape(doc.url)}" target="_blank" rel="noopener">${this.escape(doc.name)}</a>
        <span class="procurement-doc-list__meta">${this.formatBytes(doc.size)}${by ? ` · ${this.escape(by)}` : ""}</span>
        ${doc.can_delete ? `<button type="button" class="procurement-manual-attach__clear" data-remove-document="${doc.id}">Remove</button>` : ""}
      </li>`;
    }).join("");
    const documentsBlock = documents.length || req.can_manage_documents
      ? `<div class="procurement-detail-attachment procurement-detail-documents">
          <div class="procurement-manual-attach__head">
            <strong>Supporting documents${documents.length ? ` (${documents.length})` : ""}</strong>
            ${req.can_manage_documents ? `<button type="button" class="procurement-manual-attach__clear" id="procurementDetailAddDocuments">Add documents</button>` : ""}
          </div>
          ${documentRows
            ? `<ul class="procurement-doc-list">${documentRows}</ul>`
            : `<p class="procurement-doc-list__empty">No documents yet. PDF, image, Word, or Excel files up to 10 MB each.</p>`}
          <input type="file" id="procurementDetailDocuments" accept="${DOCUMENT_EXTENSIONS.map((ext) => `.${ext}`).join(",")}" multiple hidden />
        </div>`
      : "";

    this.detailEl.innerHTML = `
      ${this.renderWorkflow(req)}
      ${slipMeta}
      ${reason}${previous}${unmatched}
      <div class="procurement-detail-toolbar">
        ${toolbarToggle}
        <span class="procurement-detail-toolbar__hint">${toolbarHint}</span>
        <button type="button" class="procurement-detail-toolbar__history" data-action="history">History</button>
      </div>
      <div class="procurement-detail-table-wrap">
        <table class="product-section-table procurement-detail-table">
          <thead>
            <tr class="table__title">
              <td>Code</td>
              <td>Item</td>
              <td class="num">Stock</td>
              <td class="num">3 mo need</td>
              <td class="num">Requested</td>
              <td class="num">Applied</td>
            </tr>
          </thead>
          <tbody>
            ${itemRows || `<tr><td colspan="6" class="users-empty">${emptyMessage}</td></tr>`}
          </tbody>
        </table>
      </div>
      ${attachmentBlock}
      ${documentsBlock}
    `;

    this.toggleOverlay("procurementDetailOverlay", true);
    this.detailEl.querySelector("#procurementRequestedOnly")?.addEventListener("change", (e) => {
      this.requestedOnly = !!e.target.checked;
      this.renderDetail();
    });
    this.detailEl.querySelector("#procurementShowAllItems")?.addEventListener("change", (e) => {
      this.snapshotDeniedQtys();
      this.showAllItems = !!e.target.checked;
      this.renderDetail();
    });
    this.detailEl.querySelectorAll("[data-action]").forEach((btn) => {
      btn.addEventListener("click", () => this.onAction(btn.dataset.action));
    });
    this.detailEl.querySelector("#procurementDetailAddDocuments")?.addEventListener("click", () => {
      this.detailEl.querySelector("#procurementDetailDocuments")?.click();
    });
    this.detailEl.querySelector("#procurementDetailDocuments")?.addEventListener("change", (e) => {
      const files = Array.from(e.target.files || []);
      e.target.value = "";
      this.addDetailDocuments(files);
    });
    this.detailEl.querySelectorAll("[data-remove-document]").forEach((btn) => {
      btn.addEventListener("click", () => this.removeDetailDocument(Number(btn.dataset.removeDocument)));
    });
  }

  async addDetailDocuments(files) {
    if (!this.detail?.id || !files.length) return;
    const problems = files.map((file) => this.documentError(file)).filter(Boolean);
    const valid = files.filter((file) => !this.documentError(file));
    const requestId = this.detail.id;
    let result = { documents: null, failed: [] };
    if (valid.length) {
      Loading.show("Uploading documents", `Attaching ${valid.length} document${valid.length === 1 ? "" : "s"}…`);
      try {
        result = await this.uploadDocuments(requestId, valid);
      } finally {
        Loading.hide();
      }
    }
    if (result.documents && this.detail?.id === requestId) {
      this.detail.documents = result.documents;
      this.renderDetail();
    }
    const failed = [...problems, ...result.failed];
    if (failed.length) notifyAlert(`Some documents were not added. ${failed.join(" ")}`);
  }

  async removeDetailDocument(documentId) {
    const doc = (this.detail?.documents || []).find((d) => d.id === documentId);
    if (!doc) return;
    const ok = await confirmAction({
      title: "Remove this document?",
      message: `${doc.name} will be removed from this request.`,
      confirmLabel: "Remove",
      danger: true,
    });
    if (!ok) return;
    Loading.show("Removing document", "Updating request documents…");
    try {
      const res = await fetch(`/api/procurement-requests/${this.detail.id}/documents/${documentId}`, { method: "DELETE" });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        notifyAlert(data.error || "Could not remove this document.");
        return;
      }
      this.detail.documents = data.documents || [];
      this.renderDetail();
    } finally {
      Loading.hide();
    }
  }

  renderWorkflow(req) {
    const steps = [
      { key: "request", label: "1. Requested by", person: req.uploaded_by, done: true },
      { key: "dept", label: "2. Noted by", person: req.noted_by?.name, done: !!req.noted_at, waiting: req.status === "pending" },
      { key: "check", label: "3. Checked by", person: req.checked_by?.name, done: !!req.checked_at, waiting: req.status === "dept_noted" },
      { key: "manager", label: "4. Approved by", person: req.approved_by?.name, done: !!req.approved_at, waiting: req.status === "procurement_checked" },
    ];

    return `<ol class="procurement-workflow">
      ${steps.map((step) => {
        const state = step.done ? "is-done" : step.waiting ? "is-current" : "";
        const who = step.person
          ? this.escape(step.person)
          : step.waiting && req.assigned_to?.name
            ? `Waiting on ${this.escape(req.assigned_to.name)}`
            : "—";
        return `<li class="${state}"><strong>${step.label}</strong><span>${who}</span></li>`;
      }).join("")}
    </ol>`;
  }

  canDeleteRequest(req) {
    if (this.canDelete || this.canManageUsers) return true;
    if (!this.canEdit || !req) return false;
    return this.userId > 0 && Number(req.uploaded_by_id) === this.userId;
  }

  async onAction(action) {
    if (!this.detail) return;
    if (action === "history") return this.openHistory();
    if (action === "approve") return this.approve();
    if (action === "print") return this.printSlip();
    if (action === "deny") return this.openDeny();
    if (action === "stock") return this.openStock();
    if (action === "save-edit") return this.saveEdits();
    if (action === "resubmit") return this.resubmit();
    if (action === "return-previous") return this.returnToPrevious();
    if (action === "delete") return this.remove();
  }

  async openHistory() {
    if (!this.detail?.id) return;
    const body = document.getElementById("procurementHistoryBody");
    const meta = document.getElementById("procurementHistoryMeta");
    const title = document.getElementById("procurementHistoryTitle");
    const label = this.detail.rs_number || `Request #${this.detail.id}`;
    if (title) title.textContent = "Request history";
    if (meta) meta.textContent = label;
    if (body) body.innerHTML = `<p class="users-empty">Loading history…</p>`;
    this.toggleOverlay("procurementHistoryOverlay", true);

    try {
      const res = await fetch(`/api/procurement-requests/${this.detail.id}/history`);
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Could not load history.");
      this.renderHistory(data.events || []);
    } catch (err) {
      if (body) {
        body.innerHTML = `<p class="users-empty">${this.escape(err.message || "Could not load history.")}</p>`;
      }
    }
  }

  closeHistory() {
    this.toggleOverlay("procurementHistoryOverlay", false);
  }

  renderHistory(events) {
    const body = document.getElementById("procurementHistoryBody");
    if (!body) return;

    if (!events.length) {
      body.innerHTML = `<p class="users-empty">No history yet for this request.</p>`;
      return;
    }

    body.innerHTML = `<ol class="procurement-history-list">
      ${events.map((event) => {
        const badge = HISTORY_BADGES[event.action] || { label: "Update", tone: "gray" };
        const who = this.escape(event.user?.full_name || "Unknown user");
        const role = event.user?.role ? ` · ${this.escape(event.user.role)}` : "";
        const when = this.escape(this.formatWhen(event.created_at));
        const description = this.escape(event.description || "—");
        const lineNames = {};
        (this.detail?.items || []).forEach((line) => {
          const title = String(line?.title || "").trim();
          if (line?.id != null && title) lineNames[String(line.id)] = title;
        });
        const changes = renderActivityChanges(event.meta, (value) => this.escape(value), lineNames);
        return `<li class="procurement-history-item">
          <div class="procurement-history-item__top">
            <span class="dashboard-activity__badge dashboard-activity__badge--${badge.tone}">${badge.label}</span>
            <time class="procurement-history-item__when">${when}</time>
          </div>
          <p class="procurement-history-item__desc">${description}</p>
          <p class="procurement-history-item__who">${who}${role}</p>
          ${changes}
        </li>`;
      }).join("")}
    </ol>`;
  }

  async openManual() {
    if (!this.canEdit) return;
    this.closeDeny();
    this.closeStock();
    this.manualQtys = {};
    this.manualSearch = "";
    this.clearManualAttachment();
    this.manualDocuments = [];
    this.renderManualDocuments();
    const search = document.getElementById("procurementManualSearch");
    if (search) search.value = "";
    document.getElementById("procurementManualError")?.classList.add("--hidden");
    const body = document.getElementById("procurementManualBody");
    if (body) body.innerHTML = `<tr><td colspan="6" class="users-empty">Loading items…</td></tr>`;
    this.fillAssigneeSelect(document.getElementById("procurementManualAssignee"));
    const dest = document.getElementById("procurementManualDestination");
    const purpose = document.getElementById("procurementManualPurpose");
    const needed = document.getElementById("procurementManualDateNeeded");
    if (dest) dest.value = "";
    if (purpose) purpose.value = "";
    if (needed) needed.value = "";
    this.toggleOverlay("procurementManualOverlay", true);
    this.updateManualHint();
    if (!this.people.length) await this.loadPeople();
    else this.fillAssigneeSelect(document.getElementById("procurementManualAssignee"));
    try {
      const res = await fetch("/api/items");
      const data = await res.json();
      this.manualItems = (Array.isArray(data) ? data : []).map((item) => ({
        ...item,
        itemCode: item.itemCode ?? item.item_code ?? "",
        title: item.title || item.name || "",
        size: item.size || "",
        quantity: item.quantity ?? item.stock ?? 0,
        monthlyDemand: item.monthlyDemand ?? item.monthly_demand ?? 0,
      }));
      this.renderManualLines();
    } catch (err) {
      console.error(err);
      if (body) body.innerHTML = `<tr><td colspan="6" class="users-empty">Unable to load inventory items.</td></tr>`;
    }
  }

  closeManual() {
    this.toggleOverlay("procurementManualOverlay", false);
  }

  roundHalfDown(value) {
    const floored = Math.floor(value);
    return value - floored === 0.5 ? floored : Math.round(value);
  }

  manualMetrics(item) {
    const stock = Number(item.quantity) || 0;
    const amc = Number(item.monthlyDemand) || 0;
    const leadTimeDemand = amc * getLeadTimeMonths();
    const safetyStock = (amc + leadTimeDemand) * 0.1;
    const rop = this.roundHalfDown(leadTimeDemand) + this.roundHalfDown(safetyStock);
    const need3m = Math.max(0, Math.ceil(amc * 3 - stock));
    const missingRop = Math.max(0, rop - stock);
    return { stock, amc, rop, need3m, missingRop, belowRop: stock < rop };
  }

  filteredManualItems() {
    if (!this.manualSearch) return this.manualItems;
    return this.manualItems.filter((item) => {
      const hay = [item.itemCode, item.title, item.size].join(" ").toLowerCase();
      return hay.includes(this.manualSearch);
    });
  }

  fillManualByMode(mode) {
    let filled = 0;
    this.manualItems.forEach((item) => {
      const m = this.manualMetrics(item);
      const qty = mode === "missing-rop" ? m.missingRop : m.need3m;
      if (qty > 0) {
        this.manualQtys[item.id] = qty;
        filled += 1;
      } else {
        delete this.manualQtys[item.id];
      }
    });
    this.renderManualLines();
    const hint = document.getElementById("procurementManualHint");
    if (hint && !filled) {
      hint.textContent = mode === "missing-rop"
        ? "No items are below ROP."
        : "No items have a 3-month procurement need.";
    }
  }

  clearManualQtys() {
    this.manualQtys = {};
    this.renderManualLines();
  }

  renderManualLines() {
    const body = document.getElementById("procurementManualBody");
    if (!body) return;
    const items = this.filteredManualItems();
    if (!items.length) {
      body.innerHTML = `<tr><td colspan="6" class="users-empty">No items match this search.</td></tr>`;
      this.updateManualHint();
      return;
    }
    body.innerHTML = items.map((item) => {
      const m = this.manualMetrics(item);
      const qty = this.manualQtys[item.id] ?? "";
      const stockClass = m.belowRop ? "procurement-manual-stock--low" : "";
      const title = item.title || item.size || "Item";
      const size = item.size && item.size !== title ? item.size : "";
      return `<tr>
        <td>${this.escape(item.itemCode || "—")}</td>
        <td><strong>${this.escape(title)}</strong>${size ? `<div class="activity-logs-when"><small>${this.escape(size)}</small></div>` : ""}</td>
        <td class="${stockClass}"><strong>${m.stock}</strong></td>
        <td>${m.rop}</td>
        <td>${m.need3m > 0 ? `+${m.need3m}` : "OK"}</td>
        <td><input type="number" min="0" step="1" class="procurement-qty-input" data-item-id="${item.id}" value="${qty}" placeholder="0"></td>
      </tr>`;
    }).join("");
    this.updateManualHint();
  }

  updateManualHint() {
    const hint = document.getElementById("procurementManualHint");
    if (!hint) return;
    const count = Object.keys(this.manualQtys).length;
    const total = Object.values(this.manualQtys).reduce((sum, qty) => sum + Number(qty || 0), 0);
    hint.textContent = count
      ? `${count} line${count === 1 ? "" : "s"} ready · ${total} total qty`
      : "0 lines ready — enter quantities or use Fill Missing ROP / Fill Procurement need";
  }

  clearManualAttachment() {
    this.manualAttachmentDataUrl = null;
    const input = document.getElementById("procurementManualAttachment");
    const preview = document.getElementById("procurementManualAttachmentPreview");
    const clearBtn = document.getElementById("procurementManualAttachmentClear");
    const hint = document.getElementById("procurementManualAttachmentHint");
    const cta = document.getElementById("procurementManualAttachmentCta");
    const drop = document.getElementById("procurementManualAttachmentPick");
    if (input) input.value = "";
    if (preview) {
      preview.src = "";
      preview.classList.add("--hidden");
    }
    clearBtn?.classList.add("--hidden");
    drop?.classList.remove("has-file");
    if (cta) cta.textContent = "Click to choose image";
    if (hint) hint.textContent = "PNG, JPG, or WebP · shown at the bottom of the RS slip";
  }

  onManualAttachmentChange(event) {
    const file = event.target?.files?.[0];
    const error = document.getElementById("procurementManualError");
    if (!file) {
      this.clearManualAttachment();
      return;
    }
    if (!file.type.startsWith("image/")) {
      this.clearManualAttachment();
      if (error) {
        error.textContent = "Attachment must be an image file.";
        error.classList.remove("--hidden");
      }
      return;
    }
    if (file.size > 2500000) {
      this.clearManualAttachment();
      if (error) {
        error.textContent = "Attachment is too large. Use an image under about 2 MB.";
        error.classList.remove("--hidden");
      }
      return;
    }

    const reader = new FileReader();
    reader.onload = () => {
      this.manualAttachmentDataUrl = String(reader.result || "");
      const preview = document.getElementById("procurementManualAttachmentPreview");
      const clearBtn = document.getElementById("procurementManualAttachmentClear");
      const hint = document.getElementById("procurementManualAttachmentHint");
      const cta = document.getElementById("procurementManualAttachmentCta");
      const drop = document.getElementById("procurementManualAttachmentPick");
      if (preview) {
        preview.src = this.manualAttachmentDataUrl;
        preview.classList.remove("--hidden");
      }
      clearBtn?.classList.remove("--hidden");
      drop?.classList.add("has-file");
      if (cta) cta.textContent = "Change image";
      if (hint) hint.textContent = file.name;
      error?.classList.add("--hidden");
    };
    reader.onerror = () => {
      this.clearManualAttachment();
      if (error) {
        error.textContent = "Could not read that image.";
        error.classList.remove("--hidden");
      }
    };
    reader.readAsDataURL(file);
  }

  documentError(file) {
    const ext = String(file.name.split(".").pop() || "").toLowerCase();
    if (!DOCUMENT_EXTENSIONS.includes(ext)) {
      return `${file.name}: only PDF, image, Word, or Excel files are allowed.`;
    }
    if (file.size > DOCUMENT_MAX_BYTES) {
      return `${file.name}: larger than 10 MB.`;
    }
    return "";
  }

  addManualDocuments(fileList) {
    const error = document.getElementById("procurementManualError");
    const problems = [];
    Array.from(fileList || []).forEach((file) => {
      const problem = this.documentError(file);
      if (problem) problems.push(problem);
      else this.manualDocuments.push(file);
    });
    if (error) {
      error.textContent = problems.join(" ");
      error.classList.toggle("--hidden", !problems.length);
    }
    this.renderManualDocuments();
  }

  renderManualDocuments() {
    const list = document.getElementById("procurementManualDocumentsList");
    if (!list) return;
    list.hidden = !this.manualDocuments.length;
    list.innerHTML = this.manualDocuments.map((file, index) => `
      <li class="procurement-doc-list__item">
        <span class="procurement-doc-list__ext">${this.escape(file.name.split(".").pop())}</span>
        <span class="procurement-doc-list__name">${this.escape(file.name)}</span>
        <span class="procurement-doc-list__meta">${this.formatBytes(file.size)}</span>
        <button type="button" class="procurement-manual-attach__clear" data-remove-doc="${index}">Remove</button>
      </li>`).join("");
  }

  formatBytes(bytes) {
    const size = Number(bytes) || 0;
    if (size >= 1024 * 1024) return `${(size / (1024 * 1024)).toFixed(1)} MB`;
    if (size >= 1024) return `${Math.round(size / 1024)} KB`;
    return `${size} B`;
  }

  /** Uploads one file per request so large batches stay under the server's post size limit. */
  async uploadDocuments(requestId, files) {
    const failed = [];
    let documents = null;
    for (const file of files) {
      const form = new FormData();
      form.append("files[]", file);
      try {
        const res = await fetch(`/api/procurement-requests/${requestId}/documents`, {
          method: "POST",
          headers: { Accept: "application/json" },
          body: form,
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          const firstError = data.errors ? Object.values(data.errors).flat()[0] : null;
          throw new Error(data.error || firstError || data.message || "Upload failed.");
        }
        documents = data.documents || documents;
      } catch (err) {
        failed.push(`${file.name}: ${err.message || "Upload failed."}`);
      }
    }
    return { documents, failed };
  }

  async submitManual() {
    const error = document.getElementById("procurementManualError");
    const items = this.manualItems
      .filter((item) => Number(this.manualQtys[item.id]) > 0)
      .map((item) => ({
        item_id: item.id,
        item_code: item.itemCode || "",
        title: item.title || "Item",
        size: item.size || "",
        current_qty: Number(item.quantity) || 0,
        amc: Number(item.monthlyDemand) || 0,
        need_3m: Number(this.manualQtys[item.id]) || 0,
        need_6m: 0,
        need_1y: 0,
        method: "Manual",
        requested_qty: Number(this.manualQtys[item.id]) || 0,
      }));

    const assignedTo = Number(document.getElementById("procurementManualAssignee")?.value || 0);
    if (!items.length) {
      if (error) {
        error.textContent = "Enter at least one requested quantity greater than 0.";
        error.classList.remove("--hidden");
      }
      return;
    }
    if (!assignedTo) {
      if (error) {
        error.textContent = "Pick who should review this request next.";
        error.classList.remove("--hidden");
      }
      return;
    }

    const signature = await captureSignature({
      title: "Sign request slip",
      message: "Draw or upload your signature. It will appear on the Requested by line of the RS slip.",
      confirmLabel: "Submit with signature",
    });
    if (!signature) return;

    Loading.show("Submitting request", "Saving the requisition slip and attachment…");
    try {
      const payload = {
        source: "manual",
        original_filename: "Manual entry",
        destination: document.getElementById("procurementManualDestination")?.value.trim() || "",
        purpose: document.getElementById("procurementManualPurpose")?.value.trim() || "",
        date_needed: document.getElementById("procurementManualDateNeeded")?.value || null,
        assigned_to: assignedTo,
        signature,
        items,
      };
      if (this.manualAttachmentDataUrl) {
        payload.attachment = this.manualAttachmentDataUrl;
      }

      const res = await fetch("/api/procurement-requests", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Could not create request.");
      let failedDocuments = [];
      if (data.request?.id && this.manualDocuments.length) {
        Loading.show("Uploading documents", "Attaching supporting documents…");
        ({ failed: failedDocuments } = await this.uploadDocuments(data.request.id, this.manualDocuments));
      }
      this.closeManual();
      await this.loadRequests();
      if (data.request?.id) await this.selectRequest(data.request.id);
      if (failedDocuments.length) {
        notifyAlert(`The request was created, but some documents were not attached. You can add them from the request details. ${failedDocuments.join(" ")}`);
      }
    } catch (err) {
      if (error) {
        error.textContent = err.message || "Could not create request.";
        error.classList.remove("--hidden");
      } else {
        notifyAlert(err.message || "Could not create request.");
      }
    } finally {
      Loading.hide();
    }
  }

  async approve() {
    const step = NEXT_STEP[this.detail?.status];
    if (!step) return;
    if (step.signatureOnly) {
      const signature = await captureSignature({
        title: step.action,
        message: "Sign to approve this request. Your signature goes on the RS slip.",
        confirmLabel: step.confirm,
      });
      if (!signature) return;
      await this.post(`/api/procurement-requests/${this.detail.id}/approve`, { signature });
      return;
    }
    const choice = await this.chooseNextPerson({
      title: step.action,
      message: `Sign this step, then pick ${step.nextLabel}. Your signature goes on the RS slip.`,
      confirmLabel: step.confirm,
      requireSignature: true,
    });
    if (!choice?.assignedTo || !choice?.signature) return;
    await this.post(`/api/procurement-requests/${this.detail.id}/approve`, {
      assigned_to: choice.assignedTo,
      signature: choice.signature,
    });
  }

  printSlip() {
    if (!this.detail?.id) return;
    window.open(`/procurement-requests/${this.detail.id}/slip`, "_blank", "noopener");
  }

  openDeny() {
    this.closeStock();
    document.getElementById("procurementDenyReason").value = "";
    document.getElementById("procurementDenyError")?.classList.add("--hidden");
    this.toggleOverlay("procurementDenyOverlay", true);
  }

  closeDeny() {
    this.toggleOverlay("procurementDenyOverlay", false);
  }

  async submitDeny() {
    const reason = document.getElementById("procurementDenyReason").value.trim();
    const error = document.getElementById("procurementDenyError");
    if (reason.length < 3) {
      error.textContent = "Must be completed before denying this request.";
      error.classList.remove("--hidden");
      return;
    }
    await this.post(`/api/procurement-requests/${this.detail.id}/deny`, { reason });
    this.closeDeny();
  }

  openStock() {
    this.closeDeny();
    const host = document.getElementById("procurementStockLines");
    const items = this.detail?.items || [];
    host.innerHTML = items.length
      ? items.map((line) => `
      <label class="procurement-stock-line">
        <span>
          <strong>${this.escape(line.title)}</strong>
          <small>${this.escape(line.item_code || "")} · requested ${line.requested_qty}</small>
        </span>
        <input type="number" min="0" data-line-id="${line.id}" value="${line.requested_qty}">
      </label>
    `).join("")
      : `<p class="users-empty">No item lines on this request.</p>`;
    document.getElementById("procurementStockError")?.classList.add("--hidden");
    this.toggleOverlay("procurementStockOverlay", true);
  }

  closeStock() {
    this.toggleOverlay("procurementStockOverlay", false);
  }

  toggleOverlay(id, open) {
    const el = document.getElementById(id);
    if (!el) return;
    el.hidden = !open;
    el.classList.toggle("is-open", open);
  }

  async submitStock() {
    const items = [...document.querySelectorAll("#procurementStockLines input")].map((input) => ({
      id: Number(input.dataset.lineId),
      qty: Number(input.value || 0),
    }));
    await this.post(`/api/procurement-requests/${this.detail.id}/stock-entry`, { items });
    this.closeStock();
  }

  snapshotDeniedQtys() {
    if (!this.detailEl) return;
    this.detailEl.querySelectorAll(".procurement-qty-input").forEach((input) => {
      const lineId = Number(input.dataset.lineId || 0);
      const itemId = Number(input.dataset.itemId || 0);
      const qty = Number(input.value || 0);
      if (lineId > 0) this.deniedDraftByLine[lineId] = qty;
      if (itemId > 0) this.deniedDraftByItem[itemId] = qty;
    });
  }

  allItemLines(req) {
    const existing = req.items || [];
    const byItem = new Map();
    existing.forEach((line) => {
      if (line.item_id) byItem.set(Number(line.item_id), line);
    });
    const catalog = this.manualItems || [];
    if (!catalog.length) return existing;

    const catalogIds = new Set(catalog.map((item) => Number(item.id)));
    const unmatched = existing.filter((line) => !line.item_id);
    const leftover = existing.filter((line) => line.item_id && !catalogIds.has(Number(line.item_id)));
    const catalogRows = catalog.map((item) => {
      const found = byItem.get(Number(item.id));
      if (found) return found;
      return {
        item_id: item.id,
        item_code: item.itemCode || item.item_code || "",
        title: item.title || "",
        size: item.size || "",
        current_qty: Number(item.quantity ?? 0),
        need_3m: 0,
        requested_qty: Number(this.deniedDraftByItem[item.id] || 0),
        applied_qty: null,
        matched: true,
      };
    });
    return [...unmatched, ...leftover, ...catalogRows];
  }

  collectQtyEdits() {
    this.snapshotDeniedQtys();
    const rows = [];
    const seenItems = new Set();
    for (const line of this.detail?.items || []) {
      if (!line.id) continue;
      const qty = this.deniedDraftByLine[line.id] != null
        ? Number(this.deniedDraftByLine[line.id])
        : Number(line.requested_qty || 0);
      rows.push({ id: Number(line.id), requested_qty: qty });
      if (line.item_id) seenItems.add(Number(line.item_id));
    }
    Object.entries(this.deniedDraftByItem || {}).forEach(([itemId, qty]) => {
      const id = Number(itemId);
      const amount = Number(qty || 0);
      if (!id || amount <= 0 || seenItems.has(id)) return;
      rows.push({ item_id: id, requested_qty: amount });
    });
    return rows;
  }

  async ensureManualItemsLoaded() {
    if (this._loadingManualItems || this._manualItemsLoaded) return;
    if (Array.isArray(this.manualItems) && this.manualItems.length) {
      this._manualItemsLoaded = true;
      return;
    }
    this._loadingManualItems = true;
    try {
      const res = await fetch("/api/items");
      const data = await res.json();
      this.manualItems = (Array.isArray(data) ? data : (data.items || [])).map((item) => ({
        ...item,
        itemCode: item.itemCode ?? item.item_code ?? "",
        title: item.title || item.name || "",
      }));
    } catch (err) {
      console.error(err);
      this.manualItems = [];
    } finally {
      this._loadingManualItems = false;
      this._manualItemsLoaded = true;
    }
    if (this.detail?.status === "denied" && this.showAllItems) {
      this.snapshotDeniedQtys();
      this.renderDetail();
    }
  }

  async saveEdits() {
    const items = this.collectQtyEdits();
    if (!items.length) {
      notifyAlert("Add at least one item before saving.");
      return;
    }
    await this.put(`/api/procurement-requests/${this.detail.id}`, { items });
  }

  async returnToPrevious() {
    const target = this.detail?.return_to;
    const label = target?.name || target?.label || "the previous checker";
    const ok = await confirmAction({
      title: "Send back to previous checker?",
      message: `This denied request will return to ${label} with the rejection reason kept on file.`,
      confirmLabel: "Send back",
    });
    if (!ok) return;
    const edits = this.collectQtyEdits();
    if (edits.length) {
      const saved = await this.put(`/api/procurement-requests/${this.detail.id}`, { items: edits });
      if (!saved) return;
    }
    await this.post(`/api/procurement-requests/${this.detail.id}/return-to-previous`);
  }

  async resubmit() {
    const choice = await this.chooseNextPerson({
      title: "Resubmit request slip?",
      message: "Quantity edits will be saved. Sign again, then pick who should note this request next.",
      confirmLabel: "Resubmit",
      requireSignature: true,
    });
    if (!choice?.assignedTo || !choice?.signature) return;
    const edits = this.collectQtyEdits();
    if (edits.length) {
      const saved = await this.put(`/api/procurement-requests/${this.detail.id}`, { items: edits });
      if (!saved) return;
    }
    await this.post(`/api/procurement-requests/${this.detail.id}/resubmit`, {
      assigned_to: choice.assignedTo,
      signature: choice.signature,
    });
  }

  async remove() {
    if (!this.canDeleteRequest(this.detail)) {
      notifyAlert("You can only delete your own requests.");
      return;
    }
    const ok = await confirmAction({
      title: "Delete this request?",
      message: "This cannot be undone.",
      confirmLabel: "Delete",
      danger: true,
    });
    if (!ok) return;
    Loading.show("Deleting request", "Updating procurement records…");
    try {
    const res = await fetch(`/api/procurement-requests/${this.detail.id}`, { method: "DELETE" });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      notifyAlert(data.error || "Could not delete this request.");
      return;
    }
    this.hideDetail();
    await this.loadRequests();
    } finally {
      Loading.hide();
    }
  }

  async post(url, body) {
    Loading.show("Updating request", "Saving workflow changes…");
    try {
    const res = await fetch(url, {
      method: "POST",
      headers: body ? { "Content-Type": "application/json" } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      notifyAlert(data.error || "Request failed.");
      return;
    }
    await this.loadRequests();
    if (data.request?.id) await this.selectRequest(data.request.id);
    } finally {
      Loading.hide();
    }
  }

  async put(url, body) {
    Loading.show("Saving changes", "Updating request quantities…");
    try {
    const res = await fetch(url, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      notifyAlert(data.error || "Could not save edits.");
      return false;
    }
    await this.loadRequests();
    if (data.request?.id) await this.selectRequest(data.request.id);
    return true;
    } finally {
      Loading.hide();
    }
  }

  formatWhen(iso) {
    if (!iso) return "—";
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return "—";
    return date.toLocaleString(undefined, {
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
    });
  }

  /** Each request's requested lines, by request id, for the Particulars column. Loaded once per download. */
  async loadParticulars() {
    if (!this.particularsCache) {
      const query = new URLSearchParams({ with_items: "1", ...(this.exportQuery || {}) });
      this.particularsCache = fetch(`/api/procurement-requests?${query}`)
        .then((res) => (res.ok ? res.json() : Promise.reject(new Error("Could not load the request items."))))
        .then((data) => new Map((data.requests || []).map((r) => [r.id, r.items || []])))
        .catch((err) => {
          this.particularsCache = null;
          throw err;
        });
    }
    return this.particularsCache;
  }

  particularsText(lines = []) {
    return lines
      .filter((line) => Number(line.requested_qty) > 0)
      .map((line) => `${line.requested_qty}${line.size ? ` ${line.size}` : ""} - ${line.title}`)
      .join("\n") || "—";
  }

  getProcurementExportData(sourceRows = this.filtered(), statusFilter = this.statusFilter, particulars = null, scope = {}) {
    const allInventories = scope.scope === "all";
    const headers = [
      "RS Number",
      ...(allInventories ? ["Inventory"] : []),
      "Source",
      "Status",
      ...(particulars ? ["Particulars"] : []),
      "Purpose",
      "Destination",
      "Department",
      "Next person",
      "Lines",
      "Total qty",
      "Requested by",
      "Noted by",
      "Checked by",
      "Approved by",
      "Date needed",
      "Created",
      "Rejection reason",
    ];

    const rows = sourceRows.map((row) => {
      const badge = STATUS[row.status] || STATUS.pending;
      return [
        row.rs_number || `#${row.id}`,
        ...(allInventories ? [row.inventory_name || "—"] : []),
        row.original_filename || row.source || "—",
        badge.label,
        ...(particulars ? [this.particularsText(particulars.get(row.id))] : []),
        row.purpose || "—",
        row.destination || "—",
        row.department_name || "—",
        row.assigned_to?.name || "—",
        Number(row.line_count) || 0,
        Number(row.total_requested) || 0,
        row.uploaded_by || "—",
        row.noted_by?.name || "—",
        row.checked_by?.name || "—",
        row.approved_by?.name || "—",
        row.date_needed || "—",
        this.formatWhen(row.created_at),
        row.rejection_reason || row.previous_rejection_reason || "—",
      ];
    });

    const filterLabel = statusFilter === "all"
      ? "All requests"
      : (STATUS[statusFilter]?.label || statusFilter);
    const parts = [filterLabel];
    if (allInventories) parts.push("All inventories");
    if (scope.month) {
      const [y, m] = scope.month.split("-").map(Number);
      parts.push(new Date(y, m - 1, 1).toLocaleDateString("en-US", { month: "long", year: "numeric" }));
    }
    const title = `Procurement Report — ${parts.join(" · ")}`;

    return { headers, rows, title };
  }

  /** Used by the Reports tab: loads every request in the current inventory and opens the download dialog. */
  async exportForReports(particulars = false, { scope = "current", month = "" } = {}) {
    try {
      const filters = {};
      if (scope === "all") filters.scope = "all";
      if (month) filters.month = month;
      const res = await fetch(`/api/procurement-requests?${new URLSearchParams(filters)}`);
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Could not load procurement requests.");
      const requests = Array.isArray(data.requests) ? data.requests : [];
      if (!requests.length) {
        notifyAlert(month ? "No procurement requests were made in that month." : "There are no procurement requests to export.");
        return false;
      }
      return this.exportReport(
        (lines) => this.getProcurementExportData(requests, "all", lines, { scope, month }),
        requests.length,
        particulars,
        filters
      );
    } catch (err) {
      notifyAlert(err.message || "Could not load procurement requests.");
      return false;
    }
  }

  exportReport(
    getExportData = (particulars) => this.getProcurementExportData(this.filtered(), this.statusFilter, particulars),
    rowCount = this.filtered().length,
    particularsOn = false,
    exportQuery = {}
  ) {
    if (!rowCount) {
      notifyAlert("Nothing to export for the current filters.");
      return Promise.resolve(false);
    }

    this.particularsCache = null;
    this.exportQuery = exportQuery;
    const buildData = async (options) =>
      getExportData(options.toggles?.particulars ? await this.loadParticulars() : null);

    return DownloadOptions.open(
      { format: "pdf", paper: "A4", orientation: "landscape" },
      async (options) => {
        const { headers, rows: exportRows, title } = await buildData(options);
        const endpoint = options.format === "pdf"
          ? "/api/export/procurement/pdf"
          : "/api/export/procurement/excel";
        const payload = { headers, rows: exportRows, title };
        if (options.format === "pdf") {
          payload.paper = options.paper;
          payload.orientation = options.orientation;
          payload.fontSize = options.fontSize;
          payload.rowSize = options.rowSize;
        }

        const res = await fetch(endpoint, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });
        if (!res.ok) throw new Error("Export failed");

        const blob = await res.blob();
        const url = URL.createObjectURL(blob);
        const link = document.createElement("a");
        const stamp = new Date().toISOString().replace(/[:.]/g, "-");
        link.href = url;
        link.download = `procurement-report-${stamp}.${options.format === "pdf" ? "pdf" : "xlsx"}`;
        document.body.appendChild(link);
        link.click();
        link.remove();
        URL.revokeObjectURL(url);
      },
      {
        toggles: [
          {
            key: "particulars",
            label: "Particulars (items on each slip)",
            hint: "Adds a column listing each slip's requested items: quantity, unit and name",
            value: particularsOn,
          },
        ],
        fetchPreview: async (options, signal) => {
          const { headers, rows: exportRows, title } = await buildData(options);
          const payload = { format: options.format, headers, rows: exportRows, title };
          if (options.format === "pdf") {
            payload.paper = options.paper;
            payload.orientation = options.orientation;
            payload.fontSize = options.fontSize;
            payload.rowSize = options.rowSize;
          }
          const res = await fetch("/api/export/procurement/preview", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(payload),
            signal,
          });
          if (!res.ok) throw new Error("Preview failed");
          return res.blob();
        },
      }
    );
  }

  escape(value) {
    return String(value ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }
}

export default new ProcurementView();
