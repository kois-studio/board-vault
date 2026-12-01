import { Module } from '@nestjs/common'

import { CacheModule } from '../../common/cache/cache.module.js'
import { DatabaseModule } from '../../common/database/database.module.js'
import { NotificationsModule } from '../../core/notifications/notifications.module.js'

import { SessionRecordingService } from './session-recording.service.js'
import { SessionsController } from './sessions.controller.js'
import { SessionsService } from './sessions.service.js'

@Module({
    imports: [CacheModule, DatabaseModule, NotificationsModule],
    controllers: [SessionsController],
    providers: [SessionsService, SessionRecordingService],
})
export class SessionsModule {}
