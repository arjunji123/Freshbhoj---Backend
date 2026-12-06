import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Patch, Post, Query, Res } from '@nestjs/common';
import { ApiOperation } from '@nestjs/swagger';
import { AdminOnly, AuditAction } from '../core/admin.decorators';
import { ApiAdminList, csvResponse } from '../common';
import { AdminCatalogService } from './admin-catalog.service';
import {
  CreateCategoryDto, CreateCuisineDto, DeleteMealQuery, ListMealsQuery, ListTaxonomyQuery, MEAL_SORT, SetMealAvailabilityDto,
  SetMealBestsellerDto, UpdateCategoryDto, UpdateCuisineDto, UpdateMealDto,
} from './admin-catalog.dto';

@AdminOnly('Catalog', 'catalog')
@Controller('admin/catalog')
export class AdminCatalogController {
  constructor(private readonly service: AdminCatalogService) {}

  // ── Meals ──
  @Get('meals')
  @ApiOperation({ summary: 'List meals across kitchens (kitchenId, isAvailable, foodType, category, slot, cuisine, isBestseller, minPrice, maxPrice, q)' })
  @ApiAdminList({ sort: Object.keys(MEAL_SORT), csv: true })
  async listMeals(@Query() q: ListMealsQuery, @Res({ passthrough: true }) res: any) {
    if (q.format === 'csv') {
      const rows = await this.service.listMeals(q, true) as any[];
      return csvResponse(res, 'meals', [
        { header: 'ID', value: (r) => r.id }, { header: 'Name', value: (r) => r.name }, { header: 'Kitchen', value: (r) => r.kitchen.name },
        { header: 'Kitchen status', value: (r) => r.kitchen.status }, { header: 'Category', value: (r) => r.category?.name },
        { header: 'Cuisine', value: (r) => r.cuisine?.name }, { header: 'Food type', value: (r) => r.foodType },
        { header: 'Price', value: (r) => r.price }, { header: 'MRP', value: (r) => r.mrp }, { header: 'Slots', value: (r) => r.slots.join('|') },
        { header: 'Available', value: (r) => r.isAvailable }, { header: 'Bestseller', value: (r) => r.isBestseller },
        { header: 'Rating', value: (r) => r.rating }, { header: 'Rating count', value: (r) => r.ratingCount },
        { header: 'Orders', value: (r) => r.orderCount }, { header: 'Created', value: (r) => r.createdAt },
      ], rows);
    }
    return this.service.listMeals(q);
  }

  @Get('meals/stats') mealStats() { return this.service.mealStats(); }

  @Get('meals/:id') mealDetail(@Param('id', ParseUUIDPipe) id: string) { return this.service.mealDetail(id); }

  @Patch('meals/:id/availability') @AuditAction('meal.availability', 'Meal')
  @ApiOperation({ summary: 'Show/hide a dish for customers (Meal has no separate isActive; isAvailable is the single switch)' })
  setAvailability(@Param('id', ParseUUIDPipe) id: string, @Body() dto: SetMealAvailabilityDto) {
    return this.service.setAvailability(id, dto.isAvailable);
  }

  @Patch('meals/:id/bestseller') @AuditAction('meal.bestseller', 'Meal')
  setBestseller(@Param('id', ParseUUIDPipe) id: string, @Body() dto: SetMealBestsellerDto) {
    return this.service.setBestseller(id, dto.isBestseller);
  }

  @Patch('meals/:id') @AuditAction('meal.update', 'Meal')
  updateMeal(@Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateMealDto) {
    return this.service.updateMeal(id, dto);
  }

  @Delete('meals/:id') @AuditAction('meal.delete', 'Meal')
  @ApiOperation({ summary: 'Hard delete a dish with no order/subscription history; needs ?confirm=<slug>. Else 409 -> hide via availability.' })
  deleteMeal(@Param('id', ParseUUIDPipe) id: string, @Query() q: DeleteMealQuery) {
    return this.service.deleteMeal(id, q.confirm);
  }

  // ── Categories ──
  @Get('categories') listCategories(@Query() q: ListTaxonomyQuery) { return this.service.listCategories(q); }

  @Post('categories') @AuditAction('category.create', 'MealCategory')
  createCategory(@Body() dto: CreateCategoryDto) { return this.service.createCategory(dto); }

  @Patch('categories/:id') @AuditAction('category.update', 'MealCategory')
  updateCategory(@Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateCategoryDto) { return this.service.updateCategory(id, dto); }

  @Delete('categories/:id') @AuditAction('category.delete', 'MealCategory')
  deleteCategory(@Param('id', ParseUUIDPipe) id: string) { return this.service.deleteCategory(id); }

  // ── Cuisines ──
  @Get('cuisines') listCuisines(@Query() q: ListTaxonomyQuery) { return this.service.listCuisines(q); }

  @Post('cuisines') @AuditAction('cuisine.create', 'Cuisine')
  createCuisine(@Body() dto: CreateCuisineDto) { return this.service.createCuisine(dto); }

  @Patch('cuisines/:id') @AuditAction('cuisine.update', 'Cuisine')
  updateCuisine(@Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateCuisineDto) { return this.service.updateCuisine(id, dto); }

  @Delete('cuisines/:id') @AuditAction('cuisine.delete', 'Cuisine')
  deleteCuisine(@Param('id', ParseUUIDPipe) id: string) { return this.service.deleteCuisine(id); }
}
