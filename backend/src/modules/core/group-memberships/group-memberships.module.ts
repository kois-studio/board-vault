import { Module } from '@nestjs/common'

import { CacheModule } from '../../common/cache/cache.module.js'
import { DatabaseModule } from '../../common/database/database.module.js'
import { NotificationsModule } from '../notifications/notifications.module.js'

import { GroupMembershipsController } from './group-memberships.controller.js'
import { GroupMembershipsService } from './group-memberships.service.js'
// module dependencies

@Module({
    imports: [CacheModule, DatabaseModule, NotificationsModule],
    providers: [GroupMembershipsService],
    exports: [GroupMembershipsService],
    controllers: [GroupMembershipsController],
})
export class GroupMembershipsModule {}
