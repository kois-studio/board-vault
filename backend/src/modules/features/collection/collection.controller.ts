import {
    Body,
    Controller,
    Delete,
    Get,
    Param,
    ParseIntPipe,
    Patch,
    Post,
    Put,
    Query,
    UseGuards,
    UseInterceptors,
    UsePipes,
    ValidationPipe,
} from '@nestjs/common'
import { ApiBearerAuth, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger'

import { RequestLocale } from '../../../common/decorators/request-locale.decorator.js'
import { AuthGuard } from '../../../common/guards/auth.guard.js'
import { UserOwnershipGuard } from '../../../common/guards/ownership.guard.js'
import { RateLimit, RateLimitGuard } from '../../../common/guards/rate-limit.guard.js'
import { RATE_LIMITS } from '../../../common/guards/rate-limits.js'
import { RarelyChangingInterceptor } from '../../../common/http/rarely-changing.interceptor.js'
import { SuccessDto } from '../../../common/types/auth.type.js'
import { CollectionActivityDto } from '../../../common/types/collection-activity.type.js'
import { AddGameToCollectionBody, GameOwnedDto, SetOwnedEditionBody, UpdateGameOwnedDto } from '../../../common/types/game-owned.type.js'
import { CreateGameReviewBody, GameReviewWithGameDataDto } from '../../../common/types/game-review.type.js'
import {
    BrowseGamesQuery,
    BrowseGamesResultDto,
    GameCompleteDto,
    GameEditionChoiceDto,
    GameViewDto,
    OwnedGameCompleteDto,
} from '../../../common/types/game.type.js'
import { CatalogueTagDto } from '../../../common/types/tag.type.js'
import { WishlistResponseDto } from '../../../common/types/wishlisted-game.type.js'

import { CollectionService } from './collection.service.js'

import type { Locale } from '../../../common/i18n/locale.js'

/** Enough to enter a whole collection in one sitting, game by game. */
export const SHELF_CHANGES_PER_HOUR = 300

@UseGuards(AuthGuard)
@UsePipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }))
@ApiTags('collection')
@ApiBearerAuth()
@Controller('collection')
export class CollectionController {
    constructor(private readonly collectionService: CollectionService) {}

    @UseGuards(UserOwnershipGuard)
    @Get('/users/:userId/games')
    @ApiOperation({ summary: 'Get all games owned by a user', deprecated: false })
    @ApiResponse({
        status: 200,
        type: [OwnedGameCompleteDto],
        description: 'List of all games owned by the user, each titled after the edition the user owns when they said which',
    })
    async getGamesOwnedByUser(@Param('userId', ParseIntPipe) userId: number, @RequestLocale() locale: Locale) {
        return this.collectionService.getGamesOwnedByUser(userId, locale)
    }

    @UseGuards(UserOwnershipGuard)
    @Get('/users/:userId/games/:gameId')
    @ApiOperation({ summary: 'Game view for a user (not owned necessarily)', deprecated: false })
    @ApiResponse({ status: 200, type: GameViewDto, description: 'Game view for the user' })
    async getGameViewByUserId(
        @Param('userId', ParseIntPipe) userId: number,
        @Param('gameId', ParseIntPipe) gameId: number,
        @RequestLocale() locale: Locale,
    ) {
        return this.collectionService.getGameViewByUserId(userId, gameId, locale)
    }

    // Adding and removing share this budget (one route path): a safety net under the inbox rule that
    // already keeps a shelf's changes to one notification per reader (ActivityNotifier.shelfChanged).
    @UseGuards(UserOwnershipGuard, RateLimitGuard)
    @RateLimit(SHELF_CHANGES_PER_HOUR, 3600)
    @Post('/users/:userId/games/:gameId')
    @ApiOperation({ summary: "Add a game to a user's collection", deprecated: false })
    @ApiResponse({ status: 200, type: SuccessDto, description: "Game added to the user's collection" })
    async addGameToUserCollection(
        @Param('userId', ParseIntPipe) userId: number,
        @Param('gameId', ParseIntPipe) gameId: number,
        @Body() body: AddGameToCollectionBody,
    ) {
        return this.collectionService.addGameToUserCollection(userId, gameId, body)
    }

    @UseGuards(UserOwnershipGuard)
    @Patch('/users/:userId/games/:gameId/edition')
    @ApiOperation({ summary: 'Say which edition of a game on the shelf the user owns, or clear it', deprecated: false })
    @ApiResponse({ status: 200, type: SuccessDto, description: 'The edition of the copy was saved' })
    @ApiResponse({ status: 400, description: 'The edition belongs to another game' })
    @ApiResponse({ status: 404, description: 'The user does not own the game' })
    async setOwnedEdition(
        @Param('userId', ParseIntPipe) userId: number,
        @Param('gameId', ParseIntPipe) gameId: number,
        @Body() body: SetOwnedEditionBody,
    ) {
        return this.collectionService.setOwnedEdition(userId, gameId, body.editionId)
    }

    @UseGuards(UserOwnershipGuard, RateLimitGuard)
    @RateLimit(SHELF_CHANGES_PER_HOUR, 3600)
    @Delete('/users/:userId/games/:gameId')
    @ApiOperation({ summary: "Remove a game from a user's collection", deprecated: false })
    @ApiResponse({ status: 200, type: SuccessDto, description: "Game removed from the user's collection" })
    async removeGameFromUserCollection(@Param('userId', ParseIntPipe) userId: number, @Param('gameId', ParseIntPipe) gameId: number) {
        return this.collectionService.removeGameFromUserCollection(userId, gameId)
    }

    @UseGuards(UserOwnershipGuard)
    @Patch('/users/:userId/games/:gameId/ownership')
    @ApiOperation({ summary: 'Update ownership details of a game', deprecated: false })
    @ApiResponse({ status: 200, type: GameOwnedDto, description: 'Updated game ownership details' })
    async updateGameOwnership(
        @Param('userId', ParseIntPipe) userId: number,
        @Param('gameId', ParseIntPipe) gameId: number,
        @Body() body: UpdateGameOwnedDto,
    ) {
        return this.collectionService.updateGameOwnership(userId, gameId, body)
    }

    @UseGuards(UserOwnershipGuard)
    @Put('/users/:userId/games/:gameId/wishlist')
    @ApiOperation({ summary: 'Toggle the wishlist status of the game', deprecated: false })
    @ApiResponse({ status: 200, type: WishlistResponseDto })
    async toggleWishlist(
        @Param('userId', ParseIntPipe) userId: number,
        @Param('gameId', ParseIntPipe) gameId: number,
    ): Promise<WishlistResponseDto> {
        const isWishlisted = await this.collectionService.toggleWishlist(userId, gameId)

        return { isWishlisted }
    }

    @UseGuards(UserOwnershipGuard, RateLimitGuard)
    @Get('/users/:userId/browse/games')
    @RateLimit(RATE_LIMITS.browseCatalogue)
    @ApiOperation({ summary: 'Browse the catalogue with filters', deprecated: false })
    @ApiResponse({ status: 200, type: BrowseGamesResultDto, description: 'One page of catalogue games matching the filters' })
    async browseCatalogue(
        @Param('userId', ParseIntPipe) userId: number,
        @Query() query: BrowseGamesQuery,
        @RequestLocale() locale: Locale,
    ) {
        return this.collectionService.browseCatalogue(userId, query, locale)
    }

    @Get('/games/:gameId/editions')
    @ApiOperation({ summary: 'The editions of a game, the primary one first, to choose which one a copy is', deprecated: false })
    @ApiResponse({ status: 200, type: [GameEditionChoiceDto], description: 'Every edition of the game' })
    async getGameEditions(@Param('gameId', ParseIntPipe) gameId: number) {
        return this.collectionService.getGameEditions(gameId)
    }

    @Get('/tags')
    // The tags and their counts change only when the catalogue does; the browser may keep them (#254).
    @UseInterceptors(RarelyChangingInterceptor)
    @ApiOperation({ summary: 'Tags used by catalogue games, for the Browse filters', deprecated: false })
    @ApiResponse({ status: 200, type: [CatalogueTagDto], description: 'Tags with their category and game count' })
    async getCatalogueTags(@RequestLocale() locale: Locale) {
        return this.collectionService.getCatalogueTags(locale)
    }

    @UseGuards(UserOwnershipGuard)
    @Get('/users/:userId/reviews')
    @ApiOperation({ summary: 'Get all reviews of a user', deprecated: false })
    @ApiResponse({ status: 200, type: [GameReviewWithGameDataDto], description: 'List of all reviews of the user' })
    async getReviewsOfUser(@Param('userId', ParseIntPipe) userId: number, @RequestLocale() locale: Locale) {
        return this.collectionService.getReviewsOfUser(userId, locale)
    }

    @UseGuards(UserOwnershipGuard, RateLimitGuard)
    @Post('/users/:userId/reviews/:gameId')
    @RateLimit(RATE_LIMITS.review)
    @UsePipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }))
    @ApiOperation({ summary: 'Save a game review', deprecated: false })
    @ApiResponse({ status: 200, type: SuccessDto, description: 'The review has been succesfully saved' })
    async saveGameReview(
        @Param('userId', ParseIntPipe) userId: number,
        @Param('gameId', ParseIntPipe) gameId: number,
        @Body() gameReviewDto: CreateGameReviewBody,
    ) {
        return this.collectionService.saveGameReview(userId, gameId, gameReviewDto)
    }

    @UseGuards(UserOwnershipGuard)
    @Get('/users/:userId/wishlist')
    @ApiOperation({ summary: 'Get all wishlist of a user', deprecated: false })
    @ApiResponse({ status: 200, type: [GameCompleteDto], description: 'List of all wishlist of the user' })
    async getUserWishlist(@Param('userId', ParseIntPipe) userId: number, @RequestLocale() locale: Locale) {
        return this.collectionService.getUserWishlist(userId, locale)
    }

    @UseGuards(UserOwnershipGuard)
    @Get('/users/:userId/recent-activity')
    @ApiOperation({ summary: "Get all recent activity of a user's collection", deprecated: false })
    @ApiResponse({ status: 200, type: [CollectionActivityDto], description: 'List of all recent activity of the user' })
    async getUserCollectionActivities(@Param('userId', ParseIntPipe) userId: number, @RequestLocale() locale: Locale) {
        return this.collectionService.getUserCollectionActivities(userId, locale)
    }
}
