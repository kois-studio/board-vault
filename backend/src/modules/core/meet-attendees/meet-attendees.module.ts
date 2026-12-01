import { Module } from '@nestjs/common'

import { CacheModule } from '../../common/cache/cache.module.js'
import { DatabaseModule } from '../../common/database/database.module.js'

import { MeetAttendeesController } from './meet-attendees.controller.js'
import { MeetAttendeesService } from './meet-attendees.service.js'

@Module({
    imports: [CacheModule, DatabaseModule],
    providers: [MeetAttendeesService],
    controllers: [MeetAttendeesController],
    exports: [MeetAttendeesService],
})
export class MeetAttendeesModule {}
