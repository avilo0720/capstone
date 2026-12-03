import Storage from "./API.js";
import Pagination from "./Pagination.js";
import DownloadOptions from "./DownloadOptions.js?v=2";
import confirmAction, { notifyAlert } from "./ConfirmDialog.js";
import { promptNumber } from "./NumberPrompt.js";
import { formatLeadTime, getLeadTimeMonths, saveLeadTime } from "./Settings.js";
import { bindBackdropClose } from "./OverlayDismiss.js";

const mainApp = document.querySelector(".main");
// Selecting the prodcut modal
let addProModal;
let ProModalAddBtn;
let ProModalCancelBtn;
let ModalTitle;
let productForm;
let editToggleBtn;
let filterToggleBtn;
let filterPanel;
let filterDropdown;
let downloadToggleBtn;

// Selecting the inputs in the add Product Modal
let productNameInput;
let itemSizeInput;
let productQuantityInput;
let productPriceInput;
let productDemandInput;

// --------------------- SearchBar --------------------------------
let searchBar;

const CURRENT_INVENTORY = document.body?.dataset.inventory || "";
// Office Materials and Utilities and PA follow the office's monthly sheet:
// Balance, In, Out, cost and amount issued.
const USES_MONTHLY_SHEET = ["office-materials", "utilities-pa"].includes(CURRENT_INVENTORY);

// `hint` is the plain-language meaning shown when hovering a column header or toggle.
const STANDARD_COLUMNS = [
  { key: "no", label: "No", short: "No", required: true, hint: "Item number" },
  { key: "item", label: "Item Description", short: "Item", required: true, hint: "Item name" },
  { key: "size", label: "Unit", short: "Unit", hint: "Unit the item is counted in, such as pcs or meters" },
  { key: "stock", label: "Current Stock", short: "Stock", hint: "Quantity on hand right now" },
  { key: "monthIn", label: "In", short: "In", hint: "Quantity received this month" },
  { key: "monthOut", label: "Out", short: "Out", hint: "Quantity issued this month" },
  { key: "amc", label: "AMC", short: "AMC", hint: "Average Monthly Consumption: how many are used in a typical month" },
  { key: "cumulative", label: "Cumulative", short: "Cumul", hint: "Running total of AMC, used to sort items into FSN groups" },
  { key: "percent", label: "%", short: "%", hint: "Running share of total monthly use, used to sort items into FSN groups" },
  { key: "fsn", label: "FSN", short: "FSN", hint: "Fast-moving, Slow-moving, or Non-moving, based on how much the item is used" },
  { key: "ltd", label: "LTD", short: "LTD", hint: "Lead Time Demand: quantity used while waiting for a delivery" },
  { key: "leadTime", label: "Lead Time (Months)", short: "LT Mo", hint: "Months from ordering until the delivery arrives" },
  { key: "ss", label: "SS", short: "SS", hint: "Safety Stock: extra quantity kept for unexpected use or late deliveries" },
  { key: "rop", label: "ROP", short: "ROP", hint: "Reorder Point: order again when stock drops to this level" },
  { key: "msl", label: "MSL", short: "MSL", hint: "Minimum Stock Level: the lowest quantity that should be kept" },
  { key: "unitCost", label: "Unit Cost", short: "Cost", hint: "Price of one unit" },
  { key: "totalCost", label: "Total Cost", short: "Total", hint: "Current stock × unit cost" },
  { key: "trigger", label: "Trigger Point", short: "Trigger", hint: "Whether the item needs to be reordered now" },
];

const MONTHLY_SHEET_COLUMNS = [
  STANDARD_COLUMNS[0],
  STANDARD_COLUMNS[1],
  STANDARD_COLUMNS[2],
  { key: "balance", label: "Balance", short: "Balance", hint: "Stock at the start of this month" },
  { key: "monthIn", label: "In", short: "In", hint: "Quantity received this month" },
  { key: "monthOut", label: "Out", short: "Out", hint: "Quantity issued this month" },
  { key: "unitCost", label: "Cost per Item (Net of VAT)", short: "Cost", hint: "Price of one unit, net of VAT" },
  { key: "amountIssued", label: "Total Amount Issued (Net of VAT)", short: "Issued", hint: "Out × cost per item" },
  { key: "stock", label: "Current Stock", short: "Stock", hint: "Quantity on hand right now (Balance + In − Out)" },
];

const INVENTORY_COLUMNS = USES_MONTHLY_SHEET ? MONTHLY_SHEET_COLUMNS : STANDARD_COLUMNS;

const DEFAULT_VISIBLE_COLUMNS = USES_MONTHLY_SHEET
  ? MONTHLY_SHEET_COLUMNS.map((col) => col.key)
  : ["no", "item", "size", "stock", "monthIn", "monthOut", "amc", "fsn", "trigger"];

class InventoryUi {
  constructor() {
    this.id = 0;
    this.isSubmitting = false;
    this.isEditMode = false;
    this.canEdit = true; // default, updated in setApp()
    this.selectedFsnFilter = "";
    this.selectedTriggerFilter = "";
    this.columnWidths = {};
    this.columnWidthStorageKey = "inventoryColumnWidths";
    // Monthly-sheet inventories have their own columns, so each remembers its own choice.
    this.visibleColumnsStorageKey = USES_MONTHLY_SHEET
      ? `inventoryVisibleColumns.${CURRENT_INVENTORY}`
      : "inventoryVisibleColumns.v2"; // v2 adds In and Out, so older saved choices reset once
    this.visibleColumns = new Set(DEFAULT_VISIBLE_COLUMNS);
    this.filteredItems = [];
    this.pagination = new Pagination({
      pageSize: 10,
      onPageChange: () => this.renderTable(),
    });
  }

  setApp() {
    this.canEdit = document.body.dataset.canEdit === 'true';
    addProModal = document.querySelector(".addProSection");
    ProModalAddBtn = document.querySelector(".addProModalSubmitBtn");
    ProModalCancelBtn = document.querySelector(".addProModalCancelBtn");
    ModalTitle = document.querySelector(".addProModal__title");
    productForm = document.querySelector(".addProModal__form");
    editToggleBtn = document.querySelector(".editToggleBtn");
    filterToggleBtn = document.querySelector(".filterBtn");
    filterPanel = document.querySelector(".inventoryFilterPanel");
    filterDropdown = document.querySelector(".filterDropdown");
    downloadToggleBtn = document.querySelector(".downloadBtn");
    productNameInput = document.querySelector(".productNameInput");
    itemSizeInput = document.querySelector(".itemSizeInput");
    productQuantityInput = document.querySelector(".productQuantityInput");
    productPriceInput = document.querySelector(".productPriceInput");
    productDemandInput = document.querySelector(".productDemandInput");
    searchBar = document.querySelector(".searchBarInput");
    // Ensure table starts in fit-to-screen mode.
    localStorage.removeItem(this.columnWidthStorageKey);
    this.loadColumnWidths();
    this.loadVisibleColumns();
    this.inventoryRoot = document.querySelector(".inventory-app");
    this.pagination.setContainer(document.getElementById("inventoryPagination"));
    this.viewModal = document.getElementById("viewItemModal");
    this.viewModalBody = document.getElementById("viewItemBody");
    const viewItemClose = document.getElementById("viewItemClose");
    if (viewItemClose) {
      viewItemClose.addEventListener("click", () => this.closeViewModal());
    }
    if (this.viewModal) {
      bindBackdropClose(this.viewModal, () => this.closeViewModal(), (e) =>
        e.target.classList.contains("viewItemSection")
      );
    }

    // Hide Add/Edit/Stock buttons for view-only roles
    if (!this.canEdit) {
      const addBtn = document.querySelector(".addProBtn");
      if (addBtn) addBtn.style.display = 'none';
      if (editToggleBtn) editToggleBtn.style.display = 'none';
    }

    this.renderColumnToggleButtons();
    this.bindEvents();
    this.applyEditModeUI();
    this.applyFilterUI();

    const searchParam = new URLSearchParams(window.location.search).get("search");
    if (searchBar && searchParam) {
      searchBar.value = searchParam;
    }

    // Selecting the products table section
    this.productSectionHTMl = document.querySelector(".product-section-table");
    if (this.productSectionHTMl) {
      this.filteredItems = this.getFilteredItems(Storage.getItems());
      this.renderTable();
    }
  }

  refreshLive() {
    if (!this.productSectionHTMl) return;
    const searchValue = searchBar?.value?.trim() || "";
    if (searchValue) {
      const allItems = Storage.getItems();
      const searchedItems = allItems.filter((item) =>
        item.title.toLowerCase().trim().includes(searchValue.toLowerCase()) ||
        (item.itemCode && item.itemCode.toLowerCase().trim().includes(searchValue.toLowerCase()))
      );
      this.filteredItems = this.getFilteredItems(searchedItems);
    } else {
      this.filteredItems = this.getFilteredItems(Storage.getItems());
    }
    this.renderTable();
  }

  bindLeadTime() {
    const btn = document.getElementById("leadTimeBtn");
    if (!btn) return;

    const showValue = () => {
      const value = document.getElementById("leadTimeValue");
      if (value) value.textContent = formatLeadTime();
    };

    if (!this.canEdit) {
      btn.disabled = true;
      btn.title = "Months from ordering until delivery. Only inventory editors can change it.";
    }

    btn.addEventListener("click", async () => {
      if (!this.canEdit) return;
      const months = await promptNumber({
        title: "Procurement lead time",
        message: "Months from ordering an item until it is delivered. This applies to every inventory and recalculates LTD, SS, ROP, MSL, and the trigger point.",
        label: "Lead time (months)",
        value: getLeadTimeMonths(),
        min: 0.1,
        max: 24,
        step: 0.1,
        hint: "Example: 3.5 means about three and a half months.",
      });
      if (months === null) return;
      try {
        await saveLeadTime(months);
      } catch (err) {
        notifyAlert(err.message || "Could not save the lead time.");
      }
    });

    // Fired after this user saves, or when another user's change arrives through realtime sync.
    document.addEventListener("leadtimechange", () => {
      showValue();
      this.refreshLive();
    });
  }

  bindEvents() {
    this.bindLeadTime();

    // Submit item form from button click or Enter key.
    if (productForm) {
      productForm.addEventListener("submit", async (e) => {
        e.preventDefault();
        await this.addProductModalLogic();
      });
    }

    // Delegate Add Item trigger so it still works if element is re-rendered.
    document.addEventListener("click", (e) => {
      const addBtn = e.target.closest(".addProBtn");
      if (!addBtn) return;
      if (!ModalTitle || !ProModalAddBtn) return;
      ModalTitle.textContent = "New Item";
      ProModalAddBtn.textContent = "Add Item";
      this.openProductModal();
    });
    
    if (ProModalCancelBtn) {
      ProModalCancelBtn.addEventListener("click", (e) => {
        e.preventDefault();
        this.closeProductModal();
      });
    }

    if (addProModal) {
      bindBackdropClose(addProModal, () => this.closeProductModal(), (e) =>
        e.target.classList.contains("addProSection")
      );
    }

    if (editToggleBtn) {
      editToggleBtn.addEventListener("click", () => {
        this.isEditMode = !this.isEditMode;
        this.applyEditModeUI();
        this.renderTable();
      });
    }

    if (filterToggleBtn && filterPanel) {
      filterToggleBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        filterPanel.classList.toggle("--hidden");
      });
      filterPanel.addEventListener("click", (e) => {
        e.stopPropagation();

        const linkBtn = e.target.closest(".filterLinkBtn");
        if (linkBtn) {
          const action = linkBtn.dataset.action;
          if (action === "columns-default") this.setVisibleColumns(DEFAULT_VISIBLE_COLUMNS);
          if (action === "columns-all") this.setVisibleColumns(INVENTORY_COLUMNS.map((c) => c.key));
          this.applyFilterUI();
          this.renderTable();
          return;
        }

        const btn = e.target.closest(".filterOptionBtn");
        if (!btn) return;

        const group = btn.dataset.group;
        const value = btn.dataset.value;
        if (group === "fsn") {
          this.selectedFsnFilter = this.selectedFsnFilter === value ? "" : value;
          this.applyFilterUI();
          this.filteredItems = this.getFilteredItems(Storage.getItems());
          this.pagination.reset();
          this.renderTable();
          return;
        }
        if (group === "trigger") {
          this.selectedTriggerFilter = this.selectedTriggerFilter === value ? "" : value;
          this.applyFilterUI();
          this.filteredItems = this.getFilteredItems(Storage.getItems());
          this.pagination.reset();
          this.renderTable();
          return;
        }
        if (group === "column") {
          this.toggleColumn(value);
          this.applyFilterUI();
          this.renderTable();
        }
      });
    }

    if (downloadToggleBtn) {
      downloadToggleBtn.addEventListener("click", async (e) => {
        e.stopPropagation();
        if (filterPanel) filterPanel.classList.add("--hidden");
        await this.exportVisibleTable();
      });
    }

    document.addEventListener("click", (e) => {
      const clickedFilter =
        (filterDropdown && filterDropdown.contains(e.target)) ||
        (filterToggleBtn && filterToggleBtn.contains(e.target)) ||
        (filterPanel && filterPanel.contains(e.target));

      if (!clickedFilter && filterPanel) {
        filterPanel.classList.add("--hidden");
      }
    });
  }

  getFilteredItems(allItems) {
    const maxCumulative =
      allItems.reduce((acc, item) => acc + (Number(item.monthlyDemand) || 0), 0) || 0;
    const totalProcurementLeadTimeMonths = getLeadTimeMonths();
    let cumulativeDemand = 0;
    const rows = [];

    allItems.forEach((item) => {
      cumulativeDemand += Number(item.monthlyDemand) || 0;
      const cumulativePercent = maxCumulative === 0 ? 0 : cumulativeDemand / maxCumulative;
      const rowMetrics = this.getRowMetrics(
        item,
        cumulativeDemand,
        cumulativePercent,
        totalProcurementLeadTimeMonths
      );
      if (this.passesFilters(rowMetrics)) {
        rows.push(rowMetrics);
      }
    });

    return rows;
  }

  renderTable() {
    // The download dialog can be opened from the Reports page, where there is no inventory table.
    if (!this.productSectionHTMl) return;
    this.updateDom(this.filteredItems);
  }

  showActionsColumn() {
    return this.canEdit && this.isEditMode;
  }

  updateDom(allRowMetrics) {
    const page = this.pagination.getSlice(allRowMetrics);
    const visibleCols = this.getVisibleColumnDefs();
    const showActions = this.showActionsColumn();

    let result = `<tr class="table__title">`;
    visibleCols.forEach((col) => {
      result += `<td title="${col.hint}">${col.label}</td>`;
    });
    if (showActions) {
      result += `<td>Actions</td>`;
    }
    result += `</tr>`;

    page.items.forEach((rowMetrics) => {
      result += this.createItemHTML(rowMetrics);
    });

    this.productSectionHTMl.innerHTML = result;
    this.pagination.renderControls({
      totalItems: page.totalItems,
      totalPages: page.totalPages,
      startIndex: page.startIndex,
      endIndex: page.endIndex,
    });
    this.enableColumnResize();

    this.productSectionHTMl.querySelectorAll("tr.inventory-row").forEach((rowEl) => {
      rowEl.addEventListener("click", (e) => {
        if (e.target.closest(".editTableSection, button, input, a")) {
          return;
        }
        const id = Number(rowEl.dataset.id);
        if (id) this.openViewModal(id);
      });
    });

    const deleteBtns = document.querySelectorAll(".deleteIcon");
    deleteBtns.forEach((deleteBtn) =>
      deleteBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        const id = Number(e.currentTarget.dataset.id);
        this.deleteBtnLogic(id);
      })
    );

    const editBtns = document.querySelectorAll(".editIcon");
    editBtns.forEach((editBtn) =>
      editBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        const id = Number(e.currentTarget.dataset.id);
        this.editBtnLogic(id);
      })
    );

  }

  getRowMetrics(item, cumulativeDemand, cumulativePercent, procurementLeadTimeMonths) {
    const fsn = this.getAutoFSN(cumulativePercent);
    const leadTimeDemand = (Number(item.monthlyDemand) || 0) * procurementLeadTimeMonths;
    const roundedLeadTimeDemand = this.roundHalfDown(leadTimeDemand);
    const safetyStock = ((Number(item.monthlyDemand) || 0) + leadTimeDemand) * 0.1;
    const roundedSafetyStock = this.roundHalfDown(safetyStock);
    const currentStock = Number(item.quantity) || 0;
    const amc = Number(item.monthlyDemand) || 0;
    const reorderingPoint = roundedLeadTimeDemand + roundedSafetyStock;
    const minimumStockLevel =
      fsn === "N" && currentStock < 3
        ? 3
        : amc + leadTimeDemand + safetyStock;
    const displayedMinimumStockLevel = Math.round(minimumStockLevel);
    const totalCost = minimumStockLevel * (Number(item.price) || 0);
    const triggerPoint =
      ((reorderingPoint > currentStock && (fsn === "F" || fsn === "S")) ||
        (fsn === "N" && currentStock < 3))
        ? "RS Needed"
        : "Sufficient";
    const triggerClass =
      triggerPoint === "Sufficient" ? "trigger-pill --ok" : "trigger-pill --need";
    return {
      item,
      cumulativeDemand,
      cumulativePercent,
      procurementLeadTimeMonths,
      fsn,
      roundedLeadTimeDemand,
      roundedSafetyStock,
      currentStock,
      amc,
      reorderingPoint,
      minimumStockLevel,
      displayedMinimumStockLevel,
      totalCost,
      triggerPoint,
      triggerClass,
    };
  }

  passesFilters(rowMetrics) {
    if (this.selectedFsnFilter && rowMetrics.fsn !== this.selectedFsnFilter) return false;
    if (
      this.selectedTriggerFilter &&
      rowMetrics.triggerPoint !== this.selectedTriggerFilter
    ) {
      return false;
    }
    return true;
  }

  createItemHTML(row) {
    let actionsHtml = "";
    if (this.isEditMode && this.canEdit) {
      actionsHtml = `
        <td class="editTableSection">
          <div class="table__actions">
            <div class="table__icons">
              <button type="button" class="row-action --edit editIcon" data-id="${row.item.id}" title="Edit item" aria-label="Edit item">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>
              </button>
              <button type="button" class="row-action --delete deleteIcon" data-id="${row.item.id}" title="Delete item" aria-label="Delete item">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 6h18"/><path d="M8 6V4h8v2"/><path d="M19 6l-1 14H6L5 6"/><path d="M10 11v6M14 11v6"/></svg>
              </button>
            </div>
          </div>
        </td>`;
    }

    let cells = "";
    this.getVisibleColumnDefs().forEach((col) => {
      cells += this.renderTableCell(row, col.key);
    });

    return `<tr class="inventory-row" data-id="${row.item.id}" title="Click to view details">${cells}${actionsHtml}</tr>`;
  }

  renderTableCell(row, key) {
    if (key === "trigger") {
      return `<td><span class="${row.triggerClass}">${row.triggerPoint}</span></td>`;
    }
    return `<td>${this.getColumnValue(row, key)}</td>`;
  }

  getColumnValue(row, key) {
    switch (key) {
      case "no":
        return this.formatItemCode(row.item.itemCode);
      case "item":
        return row.item.title || "";
      case "size":
        return row.item.size || "---";
      case "stock":
        return String(row.currentStock);
      case "balance":
        return String(this.monthBalance(row.item));
      case "monthIn":
        return String(Number(row.item.monthIn) || 0);
      case "monthOut":
        return String(Number(row.item.monthOut) || 0);
      case "amountIssued":
        return `₱${this.amountIssued(row.item).toFixed(2)}`;
      case "amc":
        return String(row.amc);
      case "cumulative":
        return String(row.cumulativeDemand);
      case "percent":
        return `${(row.cumulativePercent * 100).toFixed(2)}%`;
      case "fsn":
        return row.fsn;
      case "ltd":
        return String(row.roundedLeadTimeDemand);
      case "leadTime":
        return String(row.procurementLeadTimeMonths);
      case "ss":
        return String(row.roundedSafetyStock);
      case "rop":
        return String(row.reorderingPoint);
      case "msl":
        return String(row.displayedMinimumStockLevel);
      case "unitCost":
        return `₱${(Number(row.item.price) || 0).toFixed(2)}`;
      case "totalCost":
        return `₱${row.totalCost.toFixed(2)}`;
      case "trigger":
        return row.triggerPoint;
      default:
        return "";
    }
  }

  /** Stock at the start of the month: what is on hand now, before this month's In and Out. */
  monthBalance(item) {
    return (Number(item.quantity) || 0) - (Number(item.monthIn) || 0) + (Number(item.monthOut) || 0);
  }

  amountIssued(item) {
    return (Number(item.monthOut) || 0) * (Number(item.price) || 0);
  }

  getVisibleColumnDefs() {
    return INVENTORY_COLUMNS.filter((col) => this.visibleColumns.has(col.key));
  }

  renderColumnToggleButtons() {
    const container = document.getElementById("inventoryColumnToggles");
    if (!container) return;
    container.innerHTML = INVENTORY_COLUMNS.map((col) => {
      const locked = col.required ? ' data-locked="true"' : "";
      return `<button type="button" class="filterOptionBtn" data-group="column" data-value="${col.key}" title="${col.hint}"${locked}>${col.short}</button>`;
    }).join("");
  }

  loadVisibleColumns() {
    try {
      const raw = localStorage.getItem(this.visibleColumnsStorageKey);
      if (!raw) {
        this.visibleColumns = new Set(DEFAULT_VISIBLE_COLUMNS);
        return;
      }
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) {
        this.visibleColumns = new Set(DEFAULT_VISIBLE_COLUMNS);
        return;
      }
      const valid = parsed.filter((key) => INVENTORY_COLUMNS.some((col) => col.key === key));
      DEFAULT_VISIBLE_COLUMNS.filter((key) =>
        INVENTORY_COLUMNS.find((col) => col.key === key)?.required
      ).forEach((key) => {
        if (!valid.includes(key)) valid.push(key);
      });
      this.visibleColumns = new Set(valid.length ? valid : DEFAULT_VISIBLE_COLUMNS);
    } catch (e) {
      console.error("Failed to load inventory visible columns:", e);
      this.visibleColumns = new Set(DEFAULT_VISIBLE_COLUMNS);
    }
  }

  saveVisibleColumns() {
    try {
      localStorage.setItem(
        this.visibleColumnsStorageKey,
        JSON.stringify([...this.visibleColumns])
      );
    } catch (e) {
      console.error("Failed to save inventory visible columns:", e);
    }
  }

  setVisibleColumns(keys) {
    const next = new Set(keys);
    INVENTORY_COLUMNS.forEach((col) => {
      if (col.required) next.add(col.key);
    });
    this.visibleColumns = next;
    this.saveVisibleColumns();
    this.applyFilterUI();
  }

  toggleColumn(key) {
    const col = INVENTORY_COLUMNS.find((c) => c.key === key);
    if (!col || col.required) return;
    if (this.visibleColumns.has(key)) {
      this.visibleColumns.delete(key);
    } else {
      this.visibleColumns.add(key);
    }
    this.saveVisibleColumns();
  }

  hasCustomColumns() {
    if (this.visibleColumns.size !== DEFAULT_VISIBLE_COLUMNS.length) return true;
    return DEFAULT_VISIBLE_COLUMNS.some((key) => !this.visibleColumns.has(key));
  }

  openViewModal(id) {
    const row = this.filteredItems.find((r) => r.item.id == id);
    if (!row || !this.viewModal || !this.viewModalBody) return;

    this.viewModalBody.innerHTML = `
      <div class="viewItemModal__section">
        <h3>${row.item.title}</h3>
        <p class="viewItemModal__code">Item No. ${this.formatItemCode(row.item.itemCode)}</p>
      </div>
      <div class="viewItemModal__grid">
        ${USES_MONTHLY_SHEET ? `
        <div class="viewItemModal__field"><span>Balance (Start of Month)</span><strong>${this.monthBalance(row.item)}</strong></div>
        <div class="viewItemModal__field"><span>In (This Month)</span><strong>${Number(row.item.monthIn) || 0}</strong></div>
        <div class="viewItemModal__field"><span>Out (This Month)</span><strong>${Number(row.item.monthOut) || 0}</strong></div>
        <div class="viewItemModal__field"><span>Total Amount Issued (Net of VAT)</span><strong>₱${this.amountIssued(row.item).toFixed(2)}</strong></div>` : `
        <div class="viewItemModal__field"><span>In (This Month)</span><strong>${Number(row.item.monthIn) || 0}</strong></div>
        <div class="viewItemModal__field"><span>Out (This Month)</span><strong>${Number(row.item.monthOut) || 0}</strong></div>`}
        <div class="viewItemModal__field"><span>Current Stock</span><strong>${row.currentStock}</strong></div>
        <div class="viewItemModal__field"><span>Average Monthly Consumption</span><strong>${row.amc}</strong></div>
        <div class="viewItemModal__field"><span>Cumulative Demand</span><strong>${row.cumulativeDemand}</strong></div>
        <div class="viewItemModal__field"><span>Cumulative %</span><strong>${(row.cumulativePercent * 100).toFixed(2)}%</strong></div>
        <div class="viewItemModal__field"><span>FSN Classification</span><strong>${row.fsn}</strong></div>
        <div class="viewItemModal__field"><span>Lead Time Demand (LTD)</span><strong>${row.roundedLeadTimeDemand}</strong></div>
        <div class="viewItemModal__field"><span>Procurement Lead Time</span><strong>${row.procurementLeadTimeMonths} months</strong></div>
        <div class="viewItemModal__field"><span>Safety Stock (SS)</span><strong>${row.roundedSafetyStock}</strong></div>
        <div class="viewItemModal__field"><span>Reordering Point (ROP)</span><strong>${row.reorderingPoint}</strong></div>
        <div class="viewItemModal__field"><span>Minimum Stock Level (MSL)</span><strong>${row.displayedMinimumStockLevel}</strong></div>
        <div class="viewItemModal__field"><span>Unit Cost</span><strong>₱${(Number(row.item.price) || 0).toFixed(2)}</strong></div>
        <div class="viewItemModal__field"><span>Total Cost</span><strong>₱${row.totalCost.toFixed(2)}</strong></div>
        <div class="viewItemModal__field"><span>Trigger Point</span><strong><span class="${row.triggerClass}">${row.triggerPoint}</span></strong></div>
      </div>`;

    this.viewModal.classList.remove("--hidden");
  }

  closeViewModal() {
    if (this.viewModal) this.viewModal.classList.add("--hidden");
  }

  formatItemCode(itemCode) {
    if (!itemCode) return "---";
    const normalized = String(itemCode).trim();
    const numericOnly = normalized.replace(/^item[-_\s]*/i, "");
    return numericOnly || normalized;
  }

  roundHalfDown(value) {
    const sign = value < 0 ? -1 : 1;
    const absVal = Math.abs(value);
    const floor = Math.floor(absVal);
    const fraction = absVal - floor;
    if (fraction > 0.5) return sign * (floor + 1);
    return sign * floor;
  }

  getDefaultColumnWidths(columnCount) {
    const defaults = {
      no: 72,
      item: 260,
      size: 90,
      stock: 120,
      balance: 100,
      monthIn: 80,
      monthOut: 80,
      unitCost: 140,
      amountIssued: 170,
      amc: 90,
      fsn: 72,
      trigger: 130,
    };
    const keys = this.getVisibleColumnDefs().map((col) => col.key);
    const widths = {};
    for (let i = 0; i < columnCount; i += 1) {
      // Past the data columns is the Actions column.
      widths[i] = i < keys.length ? defaults[keys[i]] || 110 : 140;
    }
    return widths;
  }

  applyColumnWidth(colIndex, width) {
    const table = this.productSectionHTMl;
    if (!table) return;
    const rows = table.querySelectorAll("tr");
    rows.forEach((row) => {
      const cell = row.children[colIndex];
      if (!cell) return;
      cell.style.width = `${width}px`;
      cell.style.minWidth = `${width}px`;
      cell.style.maxWidth = `${width}px`;
    });
  }

  enableColumnResize() {
    const table = this.productSectionHTMl;
    if (!table) return;

    const headerCells = table.querySelectorAll("tr.table__title td");
    if (!headerCells.length) return;

    const defaults = this.getDefaultColumnWidths(headerCells.length);

    headerCells.forEach((cell, colIndex) => {
      cell.querySelectorAll(".col-resize-handle").forEach((h) => h.remove());
      cell.style.position = "relative";

      const width = this.columnWidths[colIndex] || defaults[colIndex];
      this.applyColumnWidth(colIndex, width);

      // Last actions column stays fixed-ish; still allow resize but with a clearer handle
      const handle = document.createElement("span");
      handle.className = "col-resize-handle";
      handle.title = "Drag to resize column";
      cell.appendChild(handle);

      handle.addEventListener("mousedown", (e) => {
        e.preventDefault();
        e.stopPropagation();

        const startX = e.clientX;
        const startWidth = cell.getBoundingClientRect().width;
        document.body.style.userSelect = "none";
        document.body.style.cursor = "col-resize";
        handle.classList.add("is-dragging");

        const onMove = (moveEvent) => {
          const minWidth = colIndex === 1 ? 140 : 64;
          const newWidth = Math.max(minWidth, startWidth + (moveEvent.clientX - startX));
          this.columnWidths[colIndex] = newWidth;
          this.applyColumnWidth(colIndex, newWidth);
        };

        const onUp = () => {
          this.saveColumnWidths();
          document.removeEventListener("mousemove", onMove);
          document.removeEventListener("mouseup", onUp);
          document.body.style.userSelect = "";
          document.body.style.cursor = "";
          handle.classList.remove("is-dragging");
        };

        document.addEventListener("mousemove", onMove);
        document.addEventListener("mouseup", onUp);
      });
    });
  }

  applyEditModeUI() {
    if (this.inventoryRoot) {
      this.inventoryRoot.classList.toggle("--editMode", this.isEditMode);
    }
    if (editToggleBtn) {
      editToggleBtn.textContent = this.isEditMode ? "Done" : "Edit";
      editToggleBtn.classList.toggle("--active", this.isEditMode);
    }
  }

  applyFilterUI() {
    if (!filterPanel) return;
    const optionBtns = filterPanel.querySelectorAll(".filterOptionBtn");
    optionBtns.forEach((btn) => {
      const group = btn.dataset.group;
      const value = btn.dataset.value;
      let isActive = false;
      if (group === "fsn") isActive = value === this.selectedFsnFilter;
      if (group === "trigger") isActive = value === this.selectedTriggerFilter;
      if (group === "column") isActive = this.visibleColumns.has(value);
      btn.classList.toggle("--active", isActive);
    });
    if (filterToggleBtn) {
      filterToggleBtn.classList.toggle(
        "--active",
        Boolean(this.selectedFsnFilter || this.selectedTriggerFilter || this.hasCustomColumns())
      );
    }
  }

  loadColumnWidths() {
    try {
      const raw = localStorage.getItem(this.columnWidthStorageKey);
      if (!raw) return;
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object") {
        this.columnWidths = parsed;
      }
    } catch (e) {
      console.error("Failed to load inventory column widths:", e);
    }
  }

  saveColumnWidths() {
    try {
      localStorage.setItem(this.columnWidthStorageKey, JSON.stringify(this.columnWidths));
    } catch (e) {
      console.error("Failed to save inventory column widths:", e);
    }
  }

  getAutoFSN(cumulativePercent) {
    if (cumulativePercent <= 0.2) return "N";
    if (cumulativePercent < 0.7) return "S";
    return "F";
  }

  getVisibleTableData() {
    const cols = this.getVisibleColumnDefs();
    const headers = cols.map((col) => col.label);
    const rows = this.filteredItems.map((row) =>
      cols.map((col) => this.getColumnValue(row, col.key))
    );
    return { headers, rows };
  }

  /** Used by the Reports tab: every column for every item, without the Inventory page's filters. */
  exportForReports() {
    const rows = this.getFilteredItems(Storage.getItems());
    if (!rows.length) {
      notifyAlert("There are no items in this inventory to export.");
      return;
    }
    // Starts with every column; choices here don't change the Inventory page's saved columns.
    const chosen = new Set(INVENTORY_COLUMNS.map((col) => col.key));
    const chosenDefs = () => INVENTORY_COLUMNS.filter((col) => chosen.has(col.key));
    const setChosen = (keys) => {
      chosen.clear();
      keys.forEach((key) => chosen.add(key));
      INVENTORY_COLUMNS.forEach((col) => col.required && chosen.add(col.key));
    };

    this.exportVisibleTable(
      () => ({
        headers: chosenDefs().map((col) => col.label),
        rows: rows.map((row) => chosenDefs().map((col) => this.getColumnValue(row, col.key))),
      }),
      {
        defs: INVENTORY_COLUMNS,
        getVisible: () => [...chosen],
        onToggle: (key) => {
          const col = INVENTORY_COLUMNS.find((c) => c.key === key);
          if (!col || col.required) return;
          if (chosen.has(key)) chosen.delete(key);
          else chosen.add(key);
        },
        onSetDefault: () => setChosen(DEFAULT_VISIBLE_COLUMNS),
        onSetAll: () => setChosen(INVENTORY_COLUMNS.map((col) => col.key)),
      }
    );
  }

  /** Column chips in the download dialog for the Inventory page: they change the page's columns too. */
  pageColumnApi() {
    return {
      defs: INVENTORY_COLUMNS,
      getVisible: () => [...this.visibleColumns],
      onToggle: (key) => {
        this.toggleColumn(key);
        this.applyFilterUI();
        this.renderTable();
      },
      onSetDefault: () => {
        this.setVisibleColumns(DEFAULT_VISIBLE_COLUMNS);
        this.renderTable();
      },
      onSetAll: () => {
        this.setVisibleColumns(INVENTORY_COLUMNS.map((c) => c.key));
        this.renderTable();
      },
    };
  }

  exportVisibleTable(getTableData = () => this.getVisibleTableData(), columns = this.pageColumnApi()) {
    if (!getTableData().headers.length) {
      notifyAlert("Nothing to export.");
      return;
    }

    DownloadOptions.open(
      { format: "pdf", paper: "A4", orientation: "landscape" },
      async (options) => {
        const tableData = getTableData();
        const endpoint =
          options.format === "pdf" ? "/api/export/inventory/pdf" : "/api/export/inventory/excel";
        const payload = { ...tableData };
        if (options.format === "pdf") {
          payload.paper = options.paper;
          payload.orientation = options.orientation;
          payload.fontSize = options.fontSize;
          payload.rowSize = options.rowSize;
        }

        const response = await fetch(endpoint, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });
        if (!response.ok) throw new Error("Export failed");

        const blob = await response.blob();
        const url = URL.createObjectURL(blob);
        const link = document.createElement("a");
        const stamp = new Date().toISOString().replace(/[:.]/g, "-");
        link.href = url;
        link.download = `inventory-${stamp}.${options.format === "pdf" ? "pdf" : "xlsx"}`;
        document.body.appendChild(link);
        link.click();
        link.remove();
        URL.revokeObjectURL(url);
      },
      {
        fetchPreview: async (options, signal) => {
          const tableData = getTableData();
          const payload = {
            format: options.format,
            ...tableData,
          };
          if (options.format === "pdf") {
            payload.paper = options.paper;
            payload.orientation = options.orientation;
            payload.fontSize = options.fontSize;
            payload.rowSize = options.rowSize;
          }
          const res = await fetch("/api/export/inventory/preview", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(payload),
            signal,
          });
          if (!res.ok) throw new Error("Preview failed");
          return res.blob();
        },
        columns,
      }
    );
  }

  openProductModal() {
    if (!addProModal) return;
    addProModal.classList.remove("--hidden");
    this.clearInputsField();
  }

  closeProductModal() {
    if (!addProModal) return;
    addProModal.classList.add("--hidden");
    this.clearInputsField();
    this.id = 0;
  }

  clearInputsField() {
    // clear the input fields
    [
      productPriceInput,
      productQuantityInput,
      productNameInput,
      itemSizeInput,
      productDemandInput,
    ].forEach((input) => {
      if (input) input.value = "";
    });
  }

  async addProductModalLogic() {
    if (this.isSubmitting) return -1;
    this.isSubmitting = true;
    try {

      // Checking of the field are empty or not
      if (
        !productNameInput.value ||
        !productQuantityInput.value ||
        !productPriceInput.value
      ) {
        notifyAlert("Please enter all of the fields!");
        return -1;
      }
      if (
        Number(productPriceInput.value) < 0 ||
        Number(productQuantityInput.value) < 0 ||
        Number(productDemandInput.value) < 0
      ) {
        notifyAlert("Quantity, Price, and Demand should be at least 0");
        return -1;
      }

      const isEdit = Boolean(this.id);
      const itemName = productNameInput.value.trim();
      const ok = await confirmAction({
        title: isEdit ? "Save item changes?" : "Add this item?",
        message: isEdit
          ? `Update "${itemName}" with the details you entered?`
          : `Add "${itemName}" to inventory?`,
        confirmLabel: isEdit ? "Save changes" : "Add item",
      });
      if (!ok) return -1;

      // Updating Local Storage
      const saveResult = await Storage.saveItem({
        id: this.id,
        title: itemName,
        size: itemSizeInput.value.trim(),
        category: "",
        quantity: Number(productQuantityInput.value),
        price: Number(productPriceInput.value),
        monthlyDemand: Number(productDemandInput.value),
      });
      if (!saveResult?.ok) {
        notifyAlert(
          saveResult?.duplicate
            ? (saveResult.error || "Duplicate item prevented. This item already exists and was not saved.")
            : (saveResult?.error || "Failed to save item. Please check database/server and try again.")
        );
        return -1;
      }

      this.id = 0;

      if (searchBar) searchBar.value = "";

      // Updating the DOM
      this.filteredItems = this.getFilteredItems(Storage.getItems());
      this.renderTable();
      // Closing the modal
      this.closeProductModal();
    } finally {
      this.isSubmitting = false;
    }
  }

  async deleteBtnLogic(id) {
    const item = Storage.getItems().find((i) => i.id == id);
    const itemName = item?.title || "this item";
    const ok = await confirmAction({
      title: "Delete item?",
      message: `Permanently delete "${itemName}"? This cannot be undone.`,
      confirmLabel: "Delete",
      danger: true,
    });
    if (!ok) return;

    await Storage.deleteItem(id);
    if (searchBar) searchBar.value = "";

    this.filteredItems = this.getFilteredItems(Storage.getItems());
    this.renderTable();
  }

  editBtnLogic(id) {
    this.id = id;
    const allItems = Storage.getItems();
    const selectedItem = allItems.find((item) => item.id == id);

    this.openProductModal();

    ModalTitle.textContent = "Edit Item"; // Upating Modal title
    ProModalAddBtn.textContent = "Submit Edit";

    productNameInput.value = selectedItem.title;
    itemSizeInput.value = selectedItem.size || '';
    productQuantityInput.value = selectedItem.quantity;
    productPriceInput.value = selectedItem.price;
    productDemandInput.value = selectedItem.monthlyDemand || 0;
  }

  seachLogic(inputValue) {
    const targetValue = inputValue.toLowerCase().trim();
    const allItems = Storage.getItems();
    const searchedItems = targetValue
      ? allItems.filter((item) =>
          item.title.toLowerCase().trim().includes(targetValue) ||
          (item.itemCode && item.itemCode.toLowerCase().trim().includes(targetValue))
        )
      : allItems;
    this.filteredItems = this.getFilteredItems(searchedItems);
    this.pagination.reset();
    this.renderTable();
  }
}

export default new InventoryUi();
