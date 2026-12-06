import { Body, Controller, Delete, Get, Param, Put } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { ArrayMaxSize, IsArray, IsString, MaxLength } from 'class-validator';

import { RequirePermission } from '../auth/decorators/require-permission.decorator.js';
import type { AuthUser } from '../common/auth-user.js';
import { Authenticated } from '../common/decorators/authenticated.decorator.js';
import { AllowedBeforeBankingDetails } from '../common/decorators/banking-step.decorator.js';
import { CurrentUser } from '../common/decorators/current-user.decorator.js';
import { AllowedBeforeDateOfBirth } from '../common/decorators/date-of-birth-step.decorator.js';
import { SidebarVisibilityService } from './sidebar-visibility.service.js';

/** PUT /admin/sidebar-visibility/:role — the menu links hidden for that role (replaces the list). */
export class SaveSidebarVisibilityDto {
  @IsArray() @ArrayMaxSize(200) @IsString({ each: true }) @MaxLength(120, { each: true })
  hidden: string[];
}

/**
 * Sidebar Menu Management (owner 2026-12-06). Reading one's own hidden menus: anyone signed in. Managing them:
 * settings.manage (Administrators); the Super Administrator's sidebar only by the Super Administrator. Navigation only:
 * no permission or page access changes.
 */
@ApiTags('sidebar-visibility')
@Controller()
export class SidebarVisibilityController {
  constructor(private readonly sidebar: SidebarVisibilityService) {}

  /** The sidebar menus hidden for the caller's role (empty = every menu shows). */
  @Get('me/sidebar')
  @Authenticated()
  @AllowedBeforeDateOfBirth()
  @AllowedBeforeBankingDetails()
  mine(@CurrentUser() user: AuthUser) {
    return this.sidebar.mine(user);
  }

  /** Every role the caller may manage: its portal, hidden menus and the menus that can never be hidden. */
  @Get('admin/sidebar-visibility')
  @RequirePermission('settings.manage')
  list(@CurrentUser() user: AuthUser) {
    return this.sidebar.list(user);
  }

  @Put('admin/sidebar-visibility/:role')
  @RequirePermission('settings.manage')
  save(@Param('role') role: string, @Body() body: SaveSidebarVisibilityDto, @CurrentUser() user: AuthUser) {
    return this.sidebar.save(role, body.hidden, user);
  }

  /** A role's sidebar back to its defaults: every menu shows. */
  @Delete('admin/sidebar-visibility/:role')
  @RequirePermission('settings.manage')
  reset(@Param('role') role: string, @CurrentUser() user: AuthUser) {
    return this.sidebar.reset(role, user);
  }
}
