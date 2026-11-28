import { Body, Controller, Delete, Get, Header, HttpCode, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { z } from 'zod';
import type { AuthContext } from '../common/auth-context.js';
import { Audit, Ctx, RequirePermission, Validate } from '../common/decorators.js';
import { idParam } from '../common/pagination.js';
import { adjustmentBody, categoryBody, categoryPatch, importBody, levelsQuery, lowStockQuery, movementsQuery, openingBody, productCreate, productExportQuery, productListQuery, productPatch, transferBody, warehouseCreate, warehousePatch } from './inventory.schemas.js';
import { ProductsService } from './products.service.js';
import { StockOpsService } from './stock-ops.service.js';
import { WarehousesService } from './warehouses.service.js';

@ApiTags('Inventory')
@Controller('inventory')
export class InventoryController {
  constructor(
    private readonly products: ProductsService,
    private readonly warehouses: WarehousesService,
    private readonly stock: StockOpsService,
  ) {}

  // ------------------------------------------------------------------ products
  @Get('products')
  @RequirePermission('product:read')
  @Validate({ query: productListQuery })
  listProducts(@Ctx() ctx: AuthContext, @Query() q: z.infer<typeof productListQuery>) {
    return this.products.list(ctx, q);
  }

  @Get('products/export')
  @RequirePermission('product:read')
  @Validate({ query: productExportQuery })
  @Header('Content-Type', 'text/csv; charset=utf-8')
  @Header('Content-Disposition', 'attachment; filename="products.csv"')
  exportProducts(@Ctx() ctx: AuthContext, @Query() q: z.infer<typeof productExportQuery>) {
    return this.products.exportCsv(ctx, q);
  }

  /** Validates a CSV (`dryRun: true`, the default) or commits it (`dryRun: false`). Row errors are reported per line. */
  @Post('products/import')
  @HttpCode(200)
  @RequirePermission('product:create')
  @Validate({ body: importBody })
  @Audit('product.import', 'Product')
  importProducts(@Ctx() ctx: AuthContext, @Body() b: z.infer<typeof importBody>) {
    return this.products.importCsv(ctx, b);
  }

  @Get('lookups')
  @RequirePermission('product:read')
  lookups(@Ctx() ctx: AuthContext) {
    return this.products.lookups(ctx);
  }

  @Get('products/:id')
  @RequirePermission('product:read')
  @Validate({ params: idParam })
  getProduct(@Ctx() ctx: AuthContext, @Param('id') id: string) {
    return this.products.get(ctx, id);
  }

  @Post('products')
  @RequirePermission('product:create')
  @Validate({ body: productCreate })
  @Audit('product.create', 'Product')
  createProduct(@Ctx() ctx: AuthContext, @Body() b: z.infer<typeof productCreate>) {
    return this.products.create(ctx, b);
  }

  @Patch('products/:id')
  @RequirePermission('product:update')
  @Validate({ params: idParam, body: productPatch })
  @Audit('product.update', 'Product')
  updateProduct(@Ctx() ctx: AuthContext, @Param('id') id: string, @Body() b: z.infer<typeof productPatch>) {
    return this.products.update(ctx, id, b);
  }

  @Delete('products/:id')
  @HttpCode(204)
  @RequirePermission('product:delete')
  @Validate({ params: idParam })
  @Audit('product.delete', 'Product')
  async deleteProduct(@Ctx() ctx: AuthContext, @Param('id') id: string) {
    await this.products.remove(ctx, id);
  }

  @Post('products/:id/restore')
  @HttpCode(200)
  @RequirePermission('product:update')
  @Validate({ params: idParam })
  @Audit('product.restore', 'Product')
  restoreProduct(@Ctx() ctx: AuthContext, @Param('id') id: string) {
    return this.products.restore(ctx, id);
  }

  // ------------------------------------------------------------------ categories
  @Get('categories')
  @RequirePermission('product:read')
  categories(@Ctx() ctx: AuthContext) {
    return this.products.categories(ctx);
  }

  @Post('categories')
  @RequirePermission('product:create')
  @Validate({ body: categoryBody })
  @Audit('product_category.create', 'ProductCategory')
  createCategory(@Ctx() ctx: AuthContext, @Body() b: z.infer<typeof categoryBody>) {
    return this.products.createCategory(ctx, b);
  }

  @Patch('categories/:id')
  @RequirePermission('product:update')
  @Validate({ params: idParam, body: categoryPatch })
  @Audit('product_category.update', 'ProductCategory')
  updateCategory(@Ctx() ctx: AuthContext, @Param('id') id: string, @Body() b: z.infer<typeof categoryPatch>) {
    return this.products.updateCategory(ctx, id, b);
  }

  @Delete('categories/:id')
  @HttpCode(204)
  @RequirePermission('product:delete')
  @Validate({ params: idParam })
  @Audit('product_category.delete', 'ProductCategory')
  async deleteCategory(@Ctx() ctx: AuthContext, @Param('id') id: string) {
    await this.products.removeCategory(ctx, id);
  }

  // ------------------------------------------------------------------ warehouses
  @Get('warehouses')
  @RequirePermission('warehouse:read')
  listWarehouses(@Ctx() ctx: AuthContext) {
    return this.warehouses.list(ctx);
  }

  @Get('warehouses/:id')
  @RequirePermission('warehouse:read')
  @Validate({ params: idParam })
  getWarehouse(@Ctx() ctx: AuthContext, @Param('id') id: string) {
    return this.warehouses.get(ctx, id);
  }

  @Post('warehouses')
  @RequirePermission('warehouse:manage')
  @Validate({ body: warehouseCreate })
  @Audit('warehouse.create', 'Warehouse')
  createWarehouse(@Ctx() ctx: AuthContext, @Body() b: z.infer<typeof warehouseCreate>) {
    return this.warehouses.create(ctx, b);
  }

  @Patch('warehouses/:id')
  @RequirePermission('warehouse:manage')
  @Validate({ params: idParam, body: warehousePatch })
  @Audit('warehouse.update', 'Warehouse')
  updateWarehouse(@Ctx() ctx: AuthContext, @Param('id') id: string, @Body() b: z.infer<typeof warehousePatch>) {
    return this.warehouses.update(ctx, id, b);
  }

  @Post('warehouses/:id/make-default')
  @HttpCode(200)
  @RequirePermission('warehouse:manage')
  @Validate({ params: idParam })
  @Audit('warehouse.make_default', 'Warehouse')
  makeDefault(@Ctx() ctx: AuthContext, @Param('id') id: string) {
    return this.warehouses.makeDefault(ctx, id);
  }

  @Delete('warehouses/:id')
  @HttpCode(204)
  @RequirePermission('warehouse:manage')
  @Validate({ params: idParam })
  @Audit('warehouse.delete', 'Warehouse')
  async deleteWarehouse(@Ctx() ctx: AuthContext, @Param('id') id: string) {
    await this.warehouses.remove(ctx, id);
  }

  // ------------------------------------------------------------------ stock
  @Get('stock/summary')
  @RequirePermission('stock:read')
  stockSummary(@Ctx() ctx: AuthContext) {
    return this.stock.summary(ctx);
  }

  @Get('stock/levels')
  @RequirePermission('stock:read')
  @Validate({ query: levelsQuery })
  levels(@Ctx() ctx: AuthContext, @Query() q: z.infer<typeof levelsQuery>) {
    return this.stock.levels(ctx, q);
  }

  @Get('stock/movements')
  @RequirePermission('stock:read')
  @Validate({ query: movementsQuery })
  movements(@Ctx() ctx: AuthContext, @Query() q: z.infer<typeof movementsQuery>) {
    return this.stock.movements(ctx, q);
  }

  @Get('stock/low')
  @RequirePermission('stock:read')
  @Validate({ query: lowStockQuery })
  lowStock(@Ctx() ctx: AuthContext, @Query() q: z.infer<typeof lowStockQuery>) {
    return this.stock.lowStock(ctx, q);
  }

  @Post('stock/adjustments')
  @HttpCode(201)
  @RequirePermission('stock:adjust')
  @Validate({ body: adjustmentBody })
  @Audit('stock.adjust', 'StockMovement')
  adjust(@Ctx() ctx: AuthContext, @Body() b: z.infer<typeof adjustmentBody>) {
    return this.stock.adjust(ctx, b);
  }

  @Post('stock/opening')
  @HttpCode(201)
  @RequirePermission('stock:adjust')
  @Validate({ body: openingBody })
  @Audit('stock.opening', 'StockMovement')
  opening(@Ctx() ctx: AuthContext, @Body() b: z.infer<typeof openingBody>) {
    return this.stock.opening(ctx, b);
  }

  @Post('stock/transfers')
  @HttpCode(201)
  @RequirePermission('stock:adjust')
  @Validate({ body: transferBody })
  @Audit('stock.transfer', 'StockMovement')
  transfer(@Ctx() ctx: AuthContext, @Body() b: z.infer<typeof transferBody>) {
    return this.stock.transfer(ctx, b);
  }
}
