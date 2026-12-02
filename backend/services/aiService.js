import { ragService } from './ragService.js';
import { vectorService } from './vectorService.js';
import { embeddingService } from './embeddingService.js';
import { recommendationService } from './recommendationService.js';
import { Product } from '../models/Product.js';
import { User } from '../models/User.js';
import { SearchAnalytics } from '../models/SearchAnalytics.js';
import { logger } from '../utils/logger.js';

class AIService {
  constructor() {
    this.ragService = ragService;
    this.vectorService = vectorService;
    this.embeddingService = embeddingService;
    this.recommendationService = recommendationService;
    this.initialized = false;
  }

  async initialize() {
    try {
      await this.vectorService.initialize();
      this.initialized = true;
      logger.info('AI services initialized');
      return true;
    } catch (error) {
      logger.error('AI initialization failed:', error);
      return false;
    }
  }

  async processChat(message, sessionId, userId = null) {
    if (!this.initialized) throw new Error('AI services not initialized');
    return await this.ragService.processChat(message, sessionId, userId);
  }

  async searchProducts(query, filters = {}, userId = null, sessionId = null) {
    try {
      const searchStart = Date.now();

      const searchAnalytics = new SearchAnalytics({
        query: {
          original: query,
          processed: this.preprocessSearchQuery(query),
          intent: await this.detectSearchIntent(query)
        },
        user: userId,
        sessionId,
        isAuthenticated: !!userId,
        filters: this.normalizeFilters(filters),
        searchedAt: new Date()
      });

      const userContext = userId ? await this.getUserContext(userId) : {};
      const queryAnalysis = await this.ragService.analyzeQuery(query, userContext);

      const vectorResults = await this.vectorService.searchSimilarProducts(query, {
        ...filters,
        limit: 50,
        userContext
      });

      const textResults = await Product.searchProducts(query, filters).limit(20);

      const combinedResults = await this.combineAndRankResults(
        vectorResults,
        textResults,
        queryAnalysis,
        userContext
      );

      const responseTime = Date.now() - searchStart;

      searchAnalytics.results = {
        totalFound: combinedResults.length,
        returned: Math.min(combinedResults.length, filters.limit || 20),
        method: vectorResults.length > 0 ? 'hybrid' : 'text-search',
        responseTime,
        productIds: combinedResults.slice(0, 20).map(p => p._id)
      };

      searchAnalytics.aiEnhancements = {
        entities: queryAnalysis.entities || [],
        expandedTerms: queryAnalysis.expandedTerms || [],
        vectorQuery: queryAnalysis.queryEmbedding || [],
        semanticMatches: vectorResults.map(r => ({
          productId: r.productId,
          similarity: r.similarity,
          matchType: 'semantic'
        }))
      };

      await searchAnalytics.save();

      const page = filters.page || 1;
      const pageSize = filters.pageSize || 20;
      const startIndex = (page - 1) * pageSize;
      const endIndex = startIndex + pageSize;
      const paginatedResults = combinedResults.slice(startIndex, endIndex);

      logger.info(`AI search for "${query}" returned ${paginatedResults.length} results in ${responseTime}ms`);

      return {
        products: paginatedResults,
        total: combinedResults.length,
        page,
        pageSize,
        totalPages: Math.ceil(combinedResults.length / pageSize),
        searchAnalyticsId: searchAnalytics._id,
        responseTime,
        searchMethod: searchAnalytics.results.method
      };
    } catch (error) {
      logger.error('Error in AI product search:', error);
      throw error;
    }
  }

  async getPersonalizedRecommendations(userId, options = {}) {
    return await this.recommendationService.getPersonalizedRecommendations(userId, options);
  }

  async getContextualRecommendations(userId, context, contextData = {}) {
    try {
      return await this.recommendationService.getContextualRecommendations(userId, context, contextData);
    } catch (error) {
      logger.error('Contextual recommendations failed:', error);
      return [];
    }
  }

  async getProductSimilarities(productId, options = {}) {
    try {
      return await this.recommendationService.getProductSimilarities(productId, options);
    } catch (error) {
      logger.error('Product similarities failed:', error);
      return [];
    }
  }

  async getTrendingProducts(options = {}) {
    try {
      return await this.recommendationService.getTrendingProducts(options);
    } catch (error) {
      logger.error('Trending products failed:', error);
      return [];
    }
  }

  async processProductForAI(product) {
    try {
      const textEmbedding = await this.embeddingService.generateProductEmbedding(product);
      await this.vectorService.storeProductVector(product._id, product);
      await Product.findByIdAndUpdate(product._id, {
        'embeddings.text': textEmbedding,
        'embeddings.combined': textEmbedding,
        'aiMetadata.lastProcessed': new Date()
      });
      return true;
    } catch (error) {
      logger.error(`Product ${product._id} AI processing failed:`, error);
      return false;
    }
  }

  async batchProcessProducts(productIds = null, batchSize = 50) {
    const query = productIds ? { _id: { $in: productIds } } : { status: 'active' };
    const totalProducts = await Product.countDocuments(query);
    let processed = 0, errors = 0;

    for (let skip = 0; skip < totalProducts; skip += batchSize) {
      const products = await Product.find(query).skip(skip).limit(batchSize);
      const results = await Promise.allSettled(products.map(p => this.processProductForAI(p)));

      results.forEach((result, index) => {
        if (result.status === 'fulfilled') processed++;
        else {
          errors++;
          logger.warn(`Product ${products[index]._id} processing failed:`, result.reason);
        }
      });

      logger.info(`Batch progress: ${skip + products.length}/${totalProducts}`);
      await new Promise(resolve => setTimeout(resolve, 1000));
    }

    logger.info(`Batch complete: ${processed} processed, ${errors} errors`);
    return { processed, errors, total: totalProducts };
  }

  async getAIInsights(timeframe = '30d') {
    try {
      const startDate = this.getStartDate(timeframe);
      const endDate = new Date();

      const searchInsights = await SearchAnalytics.aggregate([
        { $match: { searchedAt: { $gte: startDate, $lte: endDate } } },
        {
          $group: {
            _id: null,
            totalSearches: { $sum: 1 },
            avgResponseTime: { $avg: '$results.responseTime' },
            vectorSearches: {
              $sum: { $cond: [{ $eq: ['$results.method', 'vector-search'] }, 1, 0] }
            },
            hybridSearches: {
              $sum: { $cond: [{ $eq: ['$results.method', 'hybrid'] }, 1, 0] }
            },
            avgResultsReturned: { $avg: '$results.returned' },
            conversionRate: { $avg: { $cond: ['$business.converted', 1, 0] } }
          }
        }
      ]);

      const trendingQueries = await SearchAnalytics.getSearchTrends(30);
      const recommendationStats = await this.getRecommendationStats(startDate, endDate);
      const vectorStats = await this.vectorService.getStats();

      return {
        timeframe,
        searchInsights: searchInsights[0] || {},
        trendingQueries: trendingQueries.slice(0, 10),
        recommendations: recommendationStats,
        vectorDatabase: vectorStats,
        generatedAt: new Date()
      };
    } catch (error) {
      logger.error('Error generating AI insights:', error);
      throw error;
    }
  }

  async getUserContext(userId) {
    try {
      const user = await User.findById(userId);
      if (!user) return {};
      return {
        preferences: user.preferences,
        searchHistory: user.searchHistory?.slice(-10) || [],
        viewHistory: user.viewHistory?.slice(-10) || [],
        purchaseHistory: user.purchaseHistory?.slice(-5) || []
      };
    } catch (error) {
      return {};
    }
  }

  preprocessSearchQuery(query) {
    return query.toLowerCase().trim().replace(/[^\w\s-]/g, ' ').replace(/\s+/g, ' ');
  }

  async detectSearchIntent(query) {
    const kw = query.toLowerCase();
    if (kw.includes('compare') || kw.includes('vs')) return 'comparison';
    if (kw.includes('recommend') || kw.includes('suggest')) return 'recommendation';
    if (kw.includes('style') || kw.includes('outfit')) return 'styling-advice';
    return 'product-search';
  }

  normalizeFilters(filters) {
    const norm = {};
    if (filters.category) norm.category = [].concat(filters.category);
    if (filters.priceRange) norm.priceRange = filters.priceRange;
    if (filters.brand) norm.brand = [].concat(filters.brand);
    if (filters.inStock !== undefined) norm.inStock = filters.inStock;
    if (filters.onSale !== undefined) norm.onSale = filters.onSale;
    if (filters.rating) norm.rating = filters.rating;
    return norm;
  }

  async combineAndRankResults(vectorResults, textResults, queryAnalysis, userContext) {
    const productMap = new Map();

    vectorResults.forEach(r => {
      productMap.set(r.productId, { ...r, source: 'vector', relevanceScore: r.similarity });
    });

    textResults.forEach(p => {
      if (!productMap.has(p._id.toString())) {
        productMap.set(p._id.toString(), { productId: p._id.toString(), product: p, source: 'text', relevanceScore: 0.5 });
      }
    });

    const productIds = Array.from(productMap.keys());
    const products = await Product.find({ _id: { $in: productIds } });

    const combinedResults = products.map(p => {
      const data = productMap.get(p._id.toString());
      return { ...p.toObject(), relevanceScore: data.relevanceScore, source: data.source };
    });

    const personalized = await this.applyPersonalizationScoring(combinedResults, userContext);
    return personalized.sort((a, b) => b.finalScore - a.finalScore);
  }

  async applyPersonalizationScoring(results, userContext) {
    return results.map(product => {
      let score = product.relevanceScore || 0.5;
      if (userContext.preferences?.categories?.includes(product.category)) score += 0.2;
      
      const viewedCategories = userContext.viewHistory?.map(v => v.product?.category) || [];
      if (viewedCategories.includes(product.category)) score += 0.1;
      if (product.analytics?.rating?.average >= 4.0) score += 0.1;
      if (product.inventory?.stock > 0) score += 0.05;

      return { ...product, finalScore: Math.min(score, 1.0) };
    });
  }

  async analyzeUserBehavior(user) {
    const behavior = {
      preferredCategories: [],
      priceRange: { min: 0, max: Infinity },
      brandAffinity: [],
      seasonalPreferences: [],
      purchasingPattern: 'occasional'
    };

    if (user.viewHistory?.length > 0) {
      const categories = user.viewHistory.map(v => v.productId?.category).filter(Boolean);
      behavior.preferredCategories = [...new Set(categories)];
    }

    if (user.purchaseHistory?.length > 0) {
      const amounts = user.purchaseHistory.map(p => p.amount).filter(Boolean);
      if (amounts.length > 0) {
        behavior.priceRange = { min: Math.min(...amounts), max: Math.max(...amounts) };
      }

      const daysSinceFirst = user.purchaseHistory[0]?.timestamp
        ? (Date.now() - user.purchaseHistory[0].timestamp.getTime()) / (1000 * 60 * 60 * 24)
        : 0;

      if (daysSinceFirst > 0) {
        const freq = user.purchaseHistory.length / (daysSinceFirst / 30);
        if (freq > 1) behavior.purchasingPattern = 'frequent';
        else if (freq > 0.5) behavior.purchasingPattern = 'regular';
      }
    }

    return behavior;
  }

  async enhanceWithCollaborativeFiltering(recommendations, userBehavior) {
    return recommendations;
  }

  async applyRecommendationFilters(recommendations, userPreferences, options) {
    let filtered = [...recommendations];
    if (userPreferences?.categories?.length > 0) {
      filtered = filtered.filter(r => userPreferences.categories.includes(r.metadata?.category));
    }
    if (options.category) filtered = filtered.filter(r => r.metadata?.category === options.category);
    if (options.maxPrice) filtered = filtered.filter(r => (r.metadata?.price || 0) <= options.maxPrice);
    return filtered.slice(0, options.limit || 10);
  }

  async getRecommendationStats(startDate, endDate) {
    return { totalRecommendations: 0, clickThroughRate: 0, conversionRate: 0 };
  }

  getStartDate(timeframe) {
    const days = parseInt(timeframe) || 30;
    return new Date(Date.now() - days * 24 * 60 * 60 * 1000);
  }
}

export const aiService = new AIService();