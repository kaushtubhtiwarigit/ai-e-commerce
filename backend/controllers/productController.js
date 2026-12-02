import { validationResult } from 'express-validator';
import { Product } from '../models/Product.js';
import { User } from '../models/User.js';
import { aiService } from '../services/aiService.js';
import { vectorService } from '../services/vectorService.js';
import { logger } from '../utils/logger.js';
import { cache } from '../utils/cache.js';

export const getProducts = async (req, res) => {
  try {
    const { page = 1, limit = 20, category, minPrice, maxPrice, brand, inStock, featured, onSale, sort = 'createdAt', order = 'desc', q: searchQuery } = req.query;

    if (searchQuery) return await searchProductsWithAI(req, res);

    const filter = { status: 'active' };
    
    if (category) filter.category = category;
    if (brand) filter.brand = new RegExp(brand, 'i');
    if (inStock === 'true') filter['inventory.stock'] = { $gt: 0 };
    if (featured === 'true') filter.featured = true;
    if (onSale === 'true') filter.onSale = true;

    if (minPrice || maxPrice) {
      filter['price.current'] = {};
      if (minPrice) filter['price.current'].$gte = parseFloat(minPrice);
      if (maxPrice) filter['price.current'].$lte = parseFloat(maxPrice);
    }

    const sortObj = {};
    if (sort === 'price') sortObj['price.current'] = order === 'asc' ? 1 : -1;
    else if (sort === 'rating') sortObj['analytics.rating.average'] = order === 'asc' ? 1 : -1;
    else if (sort === 'popularity') sortObj['analytics.views'] = order === 'asc' ? 1 : -1;
    else sortObj[sort] = order === 'asc' ? 1 : -1;

    const cacheKey = `products:${JSON.stringify({ filter, sortObj, page, limit })}`;
    const cached = await cache.get(cacheKey);
    if (cached) return res.status(200).json(cached);

    const skip = (parseInt(page) - 1) * parseInt(limit);
    
    const [products, total] = await Promise.all([
      Product.find(filter).sort(sortObj).skip(skip).limit(parseInt(limit)).populate('reviews.userId', 'name').lean(),
      Product.countDocuments(filter)
    ]);

    const result = {
      success: true,
      data: {
        products: products.map(p => ({ ...p, availabilityStatus: getAvailabilityStatus(p), discountPercentage: getDiscountPercentage(p), primaryImage: getPrimaryImage(p) })),
        pagination: { page: parseInt(page), limit: parseInt(limit), total, pages: Math.ceil(total / parseInt(limit)) },
        filters: { category, minPrice, maxPrice, brand, inStock, featured, onSale }
      }
    };

    await cache.set(cacheKey, result, 300);
    res.status(200).json(result);

  } catch (error) {
    logger.error('Error getting products:', error);
    res.status(500).json({ success: false, error: 'Failed to retrieve products' });
  }
};

export const searchProductsWithAI = async (req, res) => {
  try {
    const { q: query } = req.query;
    
    if (!query || query.trim().length === 0) {
      return res.status(400).json({ success: false, error: 'Search query is required' });
    }

    const userId = req.user?._id;
    const sessionId = req.headers['x-session-id'] || `search_${Date.now()}_${Math.random().toString(36).substring(7)}`;

    const results = await aiService.searchProducts(query, req.query, userId, sessionId);

    res.status(200).json({ success: true, data: { ...results, searchQuery: query, aiPowered: true } });

  } catch (error) {
    logger.error('Error in AI product search:', error);
    res.status(500).json({ success: false, error: 'Search failed' });
  }
};

export const getProduct = async (req, res) => {
  try {
    const { id } = req.params;
    const userId = req.user?._id;

    const product = await Product.findById(id)
      .populate('reviews.userId', 'name avatar')
      .populate('relatedProducts.productId', 'name price images category')
      .lean();

    if (!product) {
      return res.status(404).json({ success: false, error: 'Product not found' });
    }

    await Product.findByIdAndUpdate(id, { $inc: { 'analytics.views': 1 }, 'analytics.lastViewedAt': new Date() });

    if (userId) await trackUserView(userId, id);

    let similarProducts = [];
    try {
      const aiSimilar = await vectorService.findSimilarProducts(id, { limit: 8, threshold: 0.7 });

      if (aiSimilar.length > 0) {
        const similarIds = aiSimilar.map(s => s.productId);
        const similarProductsData = await Product.find({ _id: { $in: similarIds }, status: 'active' }).select('name price images category inventory analytics').lean();

        similarProducts = aiSimilar.map(similar => {
          const productData = similarProductsData.find(p => p._id.toString() === similar.productId);
          return productData ? { ...productData, similarity: similar.similarity, aiRecommended: true } : null;
        }).filter(Boolean);
      }
    } catch (error) {
      logger.warn('AI similar products failed, using category fallback:', error);
      similarProducts = await Product.find({ category: product.category, _id: { $ne: id }, status: 'active' }).limit(6).select('name price images category inventory analytics').lean();
    }

    let personalizedRecommendations = [];
    if (userId) {
      try {
        personalizedRecommendations = await aiService.getPersonalizedRecommendations(userId, { limit: 4, exclude: [id] });
      } catch (error) {
        logger.warn('Personalized recommendations failed:', error);
      }
    }

    res.status(200).json({
      success: true,
      data: {
        product: { ...product, availabilityStatus: getAvailabilityStatus(product), discountPercentage: getDiscountPercentage(product), primaryImage: getPrimaryImage(product) },
        similarProducts,
        personalizedRecommendations
      }
    });

  } catch (error) {
    logger.error('Error getting product:', error);
    res.status(500).json({ success: false, error: 'Failed to retrieve product' });
  }
};

export const getTrendingProducts = async (req, res) => {
  try {
    const { limit = 10, timeframe = '7d' } = req.query;

    const cacheKey = `trending:${timeframe}:${limit}`;
    const cached = await cache.get(cacheKey);
    if (cached) {
      return res.status(200).json(cached);
    }

    // Calculate trending based on recent views, purchases, and AI interactions
    const days = parseInt(timeframe) || 7;
    const startDate = new Date(Date.now() - (days * 24 * 60 * 60 * 1000));

    const trendingProducts = await Product.aggregate([
      {
        $match: {
          status: 'active',
          'analytics.lastViewedAt': { $gte: startDate }
        }
      },
      {
        $addFields: {
          trendingScore: {
            $add: [
              { $multiply: ['$analytics.views', 0.3] },
              { $multiply: ['$analytics.purchases', 2.0] },
              { $multiply: ['$analytics.cartAdds', 0.8] },
              { $multiply: ['$analytics.wishlistAdds', 0.5] },
              { $multiply: [{ $ifNull: ['$analytics.rating.average', 0] }, 10] }
            ]
          }
        }
      },
      {
        $sort: { trendingScore: -1 }
      },
      {
        $limit: parseInt(limit)
      }
    ]);

    const result = {
      success: true,
      data: {
        products: trendingProducts.map(product => ({
          ...product,
          availabilityStatus: getAvailabilityStatus(product),
          discountPercentage: getDiscountPercentage(product),
          primaryImage: getPrimaryImage(product),
          trending: true
        })),
        timeframe,
        generatedAt: new Date()
      }
    };

    // Cache for 1 hour
    await cache.set(cacheKey, result, 3600);

    res.status(200).json(result);

  } catch (error) {
    logger.error('Error getting trending products:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to retrieve trending products'
    });
  }
};

export const getRecommendations = async (req, res) => {
  try {
    const { limit = 10, type = 'personal', category, excludeViewed = false } = req.query;
    const userId = req.user._id;

    let recommendations = [];

    switch (type) {
      case 'personal':
        recommendations = await aiService.getPersonalizedRecommendations(userId, {
          limit: parseInt(limit),
          category
        });
        break;

      case 'similar':
        // Get recommendations based on recently viewed products
        const user = await User.findById(userId);
        const recentViews = user.viewHistory?.slice(-3) || [];
        
        for (const view of recentViews) {
          const similar = await vectorService.findSimilarProducts(view.productId, {
            limit: Math.ceil(parseInt(limit) / recentViews.length)
          });
          recommendations.push(...similar);
        }
        break;

      case 'trending':
        const trending = await getTrendingProducts({ query: { limit } }, { status: () => {}, json: (data) => data });
        recommendations = trending.data.products;
        break;

      default:
        return res.status(400).json({
          success: false,
          error: 'Invalid recommendation type'
        });
    }

    // Filter out viewed products if requested
    if (excludeViewed && recommendations.length > 0) {
      const user = await User.findById(userId);
      const viewedIds = new Set(user.viewHistory?.map(v => v.productId?.toString()) || []);
      recommendations = recommendations.filter(rec => !viewedIds.has(rec._id?.toString()));
    }

    res.status(200).json({
      success: true,
      data: {
        recommendations: recommendations.slice(0, parseInt(limit)),
        type,
        userId,
        generatedAt: new Date()
      }
    });

  } catch (error) {
    logger.error('Error getting recommendations:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to generate recommendations'
    });
  }
};

export const createProduct = async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ success: false, error: 'Validation failed', details: errors.array() });
    }

    const product = await Product.create({ ...req.body, createdBy: req.user._id, updatedBy: req.user._id });

    try {
      await aiService.processProductForAI(product);
    } catch (aiError) {
      logger.warn(`AI processing failed for product ${product._id}:`, aiError);
    }

    res.status(201).json({ success: true, message: 'Product created successfully', data: { product } });

  } catch (error) {
    logger.error('Error creating product:', error);
    res.status(500).json({ success: false, error: 'Failed to create product' });
  }
};

export const updateProduct = async (req, res) => {
  try {
    const { id } = req.params;

    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ success: false, error: 'Validation failed', details: errors.array() });
    }

    const product = await Product.findById(id);
    if (!product) {
      return res.status(404).json({ success: false, error: 'Product not found' });
    }

    Object.assign(product, req.body);
    product.updatedBy = req.user._id;
    await product.save();

    const contentFields = ['name', 'description', 'category', 'brand', 'specifications'];
    if (contentFields.some(field => req.body[field] !== undefined)) {
      try {
        await aiService.processProductForAI(product);
      } catch (aiError) {
        logger.warn(`AI embedding update failed for product ${id}:`, aiError);
      }
    }

    await cache.deletePattern('products:*');
    await cache.deletePattern(`product:${id}:*`);

    res.status(200).json({ success: true, message: 'Product updated successfully', data: { product } });

  } catch (error) {
    logger.error('Error updating product:', error);
    res.status(500).json({ success: false, error: 'Failed to update product' });
  }
};

export const deleteProduct = async (req, res) => {
  try {
    const { id } = req.params;

    const product = await Product.findById(id);
    if (!product) {
      return res.status(404).json({ success: false, error: 'Product not found' });
    }

    product.status = 'discontinued';
    product.updatedBy = req.user._id;
    await product.save();

    try {
      await vectorService.deleteProductVector(id);
    } catch (vectorError) {
      logger.warn(`Vector deletion failed for product ${id}:`, vectorError);
    }

    await cache.deletePattern('products:*');
    await cache.deletePattern(`product:${id}:*`);

    res.status(200).json({ success: true, message: 'Product deleted successfully' });

  } catch (error) {
    logger.error('Error deleting product:', error);
    res.status(500).json({ success: false, error: 'Failed to delete product' });
  }
};

const getAvailabilityStatus = (product) => {
  if (product.inventory?.stock === 0) return 'out-of-stock';
  if (product.inventory?.stock <= (product.inventory?.lowStockThreshold || 10)) return 'low-stock';
  return 'in-stock';
};

const getDiscountPercentage = (product) => {
  if (product.price?.original && product.price.original > product.price.current) {
    return Math.round(((product.price.original - product.price.current) / product.price.original) * 100);
  }
  return 0;
};

const getPrimaryImage = (product) => {
  if (!product.images || product.images.length === 0) return null;
  return product.images.find(img => img.isPrimary) || product.images[0];
};

const trackUserView = async (userId, productId) => {
  try {
    await User.findByIdAndUpdate(userId, {
      $push: { viewHistory: { $each: [{ productId, timestamp: new Date() }], $slice: -50 } }
    });
  } catch (error) {
    logger.warn('User view tracking failed:', error);
  }
};
