'use client'

import Link from 'next/link'
import Image from 'next/image'
import { ShoppingCart, Heart } from 'lucide-react'
import { useCart } from '@/context/CartContext'
import { useState } from 'react'

export default function ProductCard({ product }) {
  const { addItem } = useCart()
  const [isAdding, setIsAdding] = useState(false)

  const handleAddToCart = async (e) => {
    e.preventDefault()
    setIsAdding(true)
    try {
      await addItem(product)
    } catch (error) {
      console.error('Add to cart failed:', error)
    } finally {
      setIsAdding(false)
    }
  }

  const price = product.price?.current || product.price || 0
  const originalPrice = product.price?.original
  const discount = originalPrice ? Math.round(((originalPrice - price) / originalPrice) * 100) : 0
  const image = product.images?.[0]?.url || product.image || '/placeholder.png'
  const inStock = (product.inventory?.stock || product.stock || 0) > 0

  return (
    <Link href={`/products/${product._id}`} className="group">
      <div className="bg-white rounded-lg shadow-md hover:shadow-xl transition-shadow duration-300 overflow-hidden">
        <div className="relative h-64 bg-gray-100">
          <Image src={image} alt={product.name} fill className="object-cover group-hover:scale-105 transition-transform duration-300" />
          {discount > 0 && (
            <span className="absolute top-2 right-2 bg-red-500 text-white px-2 py-1 rounded-full text-xs font-bold">
              -{discount}%
            </span>
          )}
          {!inStock && (
            <span className="absolute top-2 left-2 bg-gray-800 text-white px-2 py-1 rounded-full text-xs font-bold">
              Out of Stock
            </span>
          )}
        </div>

        <div className="p-4">
          <h3 className="text-lg font-semibold text-gray-800 mb-2 line-clamp-2 group-hover:text-blue-600 transition-colors">
            {product.name}
          </h3>
          
          {product.brand && (
            <p className="text-sm text-gray-500 mb-2">{product.brand}</p>
          )}

          <div className="flex items-center justify-between mb-3">
            <div className="flex items-center space-x-2">
              <span className="text-xl font-bold text-gray-900">${price.toFixed(2)}</span>
              {originalPrice && (
                <span className="text-sm text-gray-500 line-through">${originalPrice.toFixed(2)}</span>
              )}
            </div>
            
            {product.analytics?.rating?.average > 0 && (
              <div className="flex items-center space-x-1">
                <span className="text-yellow-500">★</span>
                <span className="text-sm text-gray-600">{product.analytics.rating.average.toFixed(1)}</span>
              </div>
            )}
          </div>

          <div className="flex space-x-2">
            <button onClick={handleAddToCart} disabled={!inStock || isAdding} className="flex-1 bg-blue-600 text-white py-2 px-4 rounded-lg hover:bg-blue-700 transition-colors disabled:bg-gray-300 disabled:cursor-not-allowed flex items-center justify-center space-x-2">
              <ShoppingCart className="w-4 h-4" />
              <span>{isAdding ? 'Adding...' : inStock ? 'Add to Cart' : 'Out of Stock'}</span>
            </button>
            
            <button className="p-2 border border-gray-300 rounded-lg hover:bg-gray-50 transition-colors">
              <Heart className="w-5 h-5 text-gray-600" />
            </button>
          </div>
        </div>
      </div>
    </Link>
  )
}
