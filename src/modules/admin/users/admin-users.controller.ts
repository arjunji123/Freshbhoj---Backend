import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Patch, Post, Query, Res } from '@nestjs/common';
import { ApiOperation } from '@nestjs/swagger';
import { AdminOnly, AdminPerm, AuditAction } from '../core/admin.decorators';
import { ApiAdminList, csvResponse } from '../common';
import { AdminUsersService } from './admin-users.service';
import { ListUserLedgerQuery } from '../ledger/admin-ledger.dto';
import { BanUserDto, CoinsAdjustDto, DeleteUserQuery, ListUsersQuery, UpdateUserDto, USER_SORT, WalletAdjustDto } from './admin-users.dto';

@AdminOnly('Users', 'users')
@Controller('admin/users')
export class AdminUsersController {
  constructor(private readonly service: AdminUsersService) {}

  @Get()
  @ApiOperation({ summary: 'List customers (filters: status, role, city, hasOrders, q; from/to = created)' })
  @ApiAdminList({ sort: USER_SORT, csv: true })
  async list(@Query() q: ListUsersQuery, @Res({ passthrough: true }) res: any) {
    if (q.format === 'csv') {
      const { items } = await this.service.list(q, true);
      return csvResponse(res, 'users', [
        { header: 'ID', value: (r) => r.id }, { header: 'Name', value: (r) => r.name }, { header: 'Phone', value: (r) => r.phone },
        { header: 'Email', value: (r) => r.email }, { header: 'Role', value: (r) => r.role }, { header: 'Status', value: (r) => r.status },
        { header: 'City', value: (r) => r.city }, { header: 'Orders', value: (r) => r.ordersCount },
        { header: 'Total spent (Rs, delivered)', value: (r) => r.totalSpent }, { header: 'Wallet (Rs)', value: (r) => r.walletBalance },
        { header: 'Coins', value: (r) => r.coins }, { header: 'Referral code', value: (r) => r.referralCode },
        { header: 'Created', value: (r) => r.createdAt }, { header: 'Last active', value: (r) => r.lastActive },
      ], items);
    }
    const { items, total, page, limit } = await this.service.list(q);
    const totalPages = Math.max(Math.ceil(total / limit), 1);
    return { items, meta: { page, limit, total, totalPages, hasNextPage: page < totalPages } };
  }

  @Get('stats')
  stats() {
    return this.service.stats();
  }

  @Get(':id')
  detail(@Param('id', ParseUUIDPipe) id: string) {
    return this.service.detail(id);
  }

  @Get(':id/wallet-transactions')
  @ApiOperation({ summary: 'Paged wallet ledger of one customer (filters: type, reason, q, from/to)' })
  @ApiAdminList({ sort: ['createdAt'] })
  walletTransactions(@Param('id', ParseUUIDPipe) id: string, @Query() q: ListUserLedgerQuery) {
    return this.service.walletTransactions(id, q);
  }

  @Get(':id/coin-transactions')
  @ApiOperation({ summary: 'Paged FreshBhoj Coins ledger of one customer (filters: type, reason, q, from/to)' })
  @ApiAdminList({ sort: ['createdAt'] })
  coinTransactions(@Param('id', ParseUUIDPipe) id: string, @Query() q: ListUserLedgerQuery) {
    return this.service.coinTransactions(id, q);
  }

  @Patch(':id') @AuditAction('user.update', 'User')
  update(@Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateUserDto) {
    return this.service.update(id, dto);
  }

  @Post(':id/ban') @AuditAction('user.ban', 'User')
  ban(@Param('id', ParseUUIDPipe) id: string, @Body() dto: BanUserDto) {
    return this.service.ban(id, dto);
  }

  @Post(':id/unban') @AuditAction('user.unban', 'User')
  unban(@Param('id', ParseUUIDPipe) id: string) {
    return this.service.unban(id);
  }

  @Post(':id/wallet-adjust') @AdminPerm('users:money') @AuditAction('user.wallet-adjust', 'User')
  @ApiOperation({ summary: 'Atomic wallet credit/debit; ledger row reason ADMIN_ADJUSTMENT with the reason text as an internal note' })
  walletAdjust(@Param('id', ParseUUIDPipe) id: string, @Body() dto: WalletAdjustDto) {
    return this.service.walletAdjust(id, dto);
  }

  @Post(':id/coins-adjust') @AdminPerm('users:money') @AuditAction('user.coins-adjust', 'User')
  @ApiOperation({ summary: 'Grant (positive) or deduct (negative) FreshBhoj Coins atomically' })
  coinsAdjust(@Param('id', ParseUUIDPipe) id: string, @Body() dto: CoinsAdjustDto) {
    return this.service.coinsAdjust(id, dto);
  }

  @Post(':id/force-logout') @AuditAction('user.force-logout', 'User')
  forceLogout(@Param('id', ParseUUIDPipe) id: string) {
    return this.service.forceLogout(id);
  }

  @Delete(':id') @AuditAction('user.delete', 'User')
  @ApiOperation({ summary: 'Soft delete + anonymise. Needs ?confirm=<phone>.' })
  remove(@Param('id', ParseUUIDPipe) id: string, @Query() q: DeleteUserQuery) {
    return this.service.remove(id, q.confirm);
  }
}
