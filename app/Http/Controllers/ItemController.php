<?php

namespace App\Http\Controllers;

use App\Models\Inventory;
use App\Models\Item;
use App\Models\Transaction;
use App\Services\ActivityLogger;
use App\Support\ActivityChangeSet;
use App\Support\InventoryContext;
use App\Support\RolePermissions;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;

class ItemController extends Controller
{
    public function __construct(private ActivityLogger $activity)
    {
    }

    public function index(Request $request): JsonResponse
    {
        $inventoryId = InventoryContext::currentId($request);
        if (!$inventoryId) {
            return response()->json([]);
        }

        $items = Item::catalogForInventory($inventoryId);
        $movement = $this->monthMovement($items->pluck('id')->all());

        return response()->json($items->map(function (Item $item) use ($movement) {
            $row = $item->toArray();
            $row['monthIn'] = (int) ($movement[$item->id]['add'] ?? 0);
            $row['monthOut'] = (int) ($movement[$item->id]['use'] ?? 0);

            return $row;
        })->values());
    }

    /** Quantity received (add) and issued (use) per item in the current calendar month. */
    private function monthMovement(array $itemIds): array
    {
        if (!$itemIds) {
            return [];
        }

        $rows = DB::table('transactions')
            ->whereIn('itemId', $itemIds)
            ->where('transactionDate', '>=', now()->startOfMonth())
            ->where('transactionDate', '<', now()->startOfMonth()->addMonth())
            ->groupBy('itemId', 'action')
            ->selectRaw('itemId, action, SUM(quantity) as total')
            ->get();

        $movement = [];
        foreach ($rows as $row) {
            $movement[$row->itemId][$row->action] = (int) $row->total;
        }

        return $movement;
    }

    public function store(Request $request): JsonResponse
    {
        $user = $request->session()->get('user');

        if (!RolePermissions::canEdit($user)) {
            return response()->json(['error' => 'You do not have permission to modify items'], 403);
        }

        $data = $request->validate([
            'id' => ['nullable'],
            'itemCode' => ['nullable', 'string'],
            'title' => ['required', 'string'],
            'size' => ['nullable', 'string'],
            'category' => ['nullable', 'string'],
            'quantity' => ['nullable', 'integer'],
            'price' => ['nullable', 'numeric'],
            'monthlyDemand' => ['nullable', 'integer'],
        ]);

        $normalizedId = (int) ($data['id'] ?? 0);
        $now = now();
        $inventoryId = InventoryContext::currentId($request);

        if (!$inventoryId) {
            return response()->json(['error' => 'You do not have access to this inventory'], 403);
        }

        $title = trim((string) $data['title']);
        $size = trim((string) ($data['size'] ?? ''));
        // Not editable; an item keeps the fund it was imported with (Utilities and PA).
        $fundSource = $normalizedId > 0 ? Item::query()->whereKey($normalizedId)->value('fundSource') : null;

        $duplicate = Item::query()
            ->where('inventory_id', $inventoryId)
            ->whereRaw('LOWER(TRIM(title)) = ?', [mb_strtolower($title)])
            ->whereRaw('LOWER(TRIM(COALESCE(size, ""))) = ?', [mb_strtolower($size)])
            // The same item bought from two funds is two rows; editing one must not clash with the other.
            ->when($normalizedId > 0, fn ($q) => $q->whereRaw('COALESCE(fundSource, "") = ?', [$fundSource ?? '']))
            ->when($normalizedId > 0, fn ($q) => $q->where('id', '!=', $normalizedId))
            ->first();

        if ($duplicate) {
            $label = $size !== '' ? "{$title} ({$size})" : $title;

            return response()->json([
                'error' => 'Duplicate item prevented. "'.$label.'" already exists in this inventory and was not saved.',
                'duplicate' => true,
                'existing_id' => $duplicate->id,
                'existing_itemCode' => $duplicate->itemCode,
            ], 422);
        }

        $data['title'] = $title;
        $data['size'] = $size !== '' ? $size : null;

        if ($normalizedId > 0) {
            $current = Item::find($normalizedId);
            $currentItemCode = $current?->itemCode;
            $after = [
                'itemCode' => $data['itemCode'] ?? $currentItemCode,
                'title' => $data['title'],
                'size' => $data['size'] ?? null,
                'category' => $data['category'] ?? null,
                'quantity' => $data['quantity'] ?? 0,
                'price' => $data['price'] ?? 0,
                'monthlyDemand' => $data['monthlyDemand'] ?? 0,
            ];

            Item::where('id', $normalizedId)->update([
                ...$after,
                'updated' => $now,
            ]);

            // A stock adjustment counts as this month's In (increase) or Out (decrease).
            $quantityChange = (int) $after['quantity'] - (int) ($current?->quantity ?? 0);
            if ($current && $quantityChange !== 0) {
                Transaction::create([
                    'itemId' => $normalizedId,
                    'action' => $quantityChange > 0 ? 'add' : 'use',
                    'quantity' => abs($quantityChange),
                    'transactionDate' => $now,
                    'created_at' => $now,
                ]);
            }

            $this->activity->log(
                $request,
                'updated',
                'Updated item "'.$data['title'].'"',
                'item',
                $normalizedId,
                [
                    'itemCode' => $after['itemCode'],
                    'changes' => ActivityChangeSet::diff([
                        'itemCode' => $current?->itemCode,
                        'title' => $current?->title,
                        'size' => $current?->size,
                        'category' => $current?->category,
                        'quantity' => $current?->quantity,
                        'price' => $current?->price,
                        'monthlyDemand' => $current?->monthlyDemand,
                    ], $after, $this->itemFieldLabels()),
                ]
            );

            return response()->json([
                'success' => true,
                'id' => $normalizedId,
                'itemCode' => $data['itemCode'] ?? $currentItemCode,
            ]);
        }

        $itemCodes = Item::query()
            ->when($inventoryId, fn ($q) => $q->where('inventory_id', $inventoryId))
            ->pluck('itemCode');
        $maxItemCode = 0;

        foreach ($itemCodes as $code) {
            $rawCode = trim((string) $code);
            if (preg_match('/(\d+)/', $rawCode, $matches)) {
                $codeNum = (int) $matches[1];
                if ($codeNum > $maxItemCode) {
                    $maxItemCode = $codeNum;
                }
            }
        }

        $prefix = match (Inventory::query()->whereKey($inventoryId)->value('slug')) {
            'office-materials' => 'OFF-',
            'utilities-pa' => 'UTL-',
            default => 'ITEM-',
        };
        $nextItemCode = $prefix.($maxItemCode + 1);

        $item = Item::create([
            'inventory_id' => $inventoryId,
            'itemCode' => $nextItemCode,
            'title' => $data['title'],
            'size' => $data['size'] ?? null,
            'category' => $data['category'] ?? null,
            'quantity' => $data['quantity'] ?? 0,
            'price' => $data['price'] ?? 0,
            'monthlyDemand' => $data['monthlyDemand'] ?? 0,
            'updated' => $now,
        ]);

        $this->activity->log(
            $request,
            'created',
            'Added item "'.$data['title'].'"',
            'item',
            (int) $item->id,
            [
                'itemCode' => $nextItemCode,
                'quantity' => $data['quantity'] ?? 0,
                'changes' => ActivityChangeSet::snapshot([
                    'itemCode' => $nextItemCode,
                    'title' => $data['title'],
                    'size' => $data['size'] ?? null,
                    'category' => $data['category'] ?? null,
                    'quantity' => $data['quantity'] ?? 0,
                    'price' => $data['price'] ?? 0,
                    'monthlyDemand' => $data['monthlyDemand'] ?? 0,
                ], $this->itemFieldLabels()),
            ]
        );

        return response()->json([
            'success' => true,
            'id' => $item->id,
            'itemCode' => $nextItemCode,
        ]);
    }

    public function destroy(Request $request, int $id): JsonResponse
    {
        $user = $request->session()->get('user');

        if (!RolePermissions::canEdit($user)) {
            return response()->json(['error' => 'You do not have permission to delete items'], 403);
        }

        $item = Item::find($id);
        $title = $item?->title ?? ('#'.$id);

        Item::where('id', $id)->delete();

        $this->activity->log(
            $request,
            'deleted',
            'Deleted item "'.$title.'"',
            'item',
            $id,
            [
                'itemCode' => $item?->itemCode,
                'changes' => ActivityChangeSet::snapshot([
                    'itemCode' => $item?->itemCode,
                    'title' => $item?->title,
                    'size' => $item?->size,
                    'category' => $item?->category,
                    'quantity' => $item?->quantity,
                    'price' => $item?->price,
                    'monthlyDemand' => $item?->monthlyDemand,
                ], $this->itemFieldLabels()),
            ]
        );

        return response()->json(['success' => true]);
    }

    private function itemFieldLabels(): array
    {
        return [
            'itemCode' => 'Item code',
            'title' => 'Name',
            'size' => 'Unit',
            'category' => 'Category',
            'quantity' => 'Quantity',
            'price' => 'Unit cost',
            'monthlyDemand' => 'Monthly demand',
        ];
    }
}
