'use client'

import { createContext, useContext, useState, useEffect } from 'react'
import api from '@/services/api'

const CartContext = createContext({})

export function CartProvider({ children }) {
  const [items, setItems] = useState([])
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    loadCart()
  }, [])

  const loadCart = async () => {
    const token = localStorage.getItem('token')
    if (!token) {
      const localCart = JSON.parse(localStorage.getItem('cart') || '[]')
      setItems(localCart)
      setLoading(false)
      return
    }

    try {
      const response = await api.get('/cart')
      setItems(response.data.data.items || [])
    } catch (error) {
      const localCart = JSON.parse(localStorage.getItem('cart') || '[]')
      setItems(localCart)
    } finally {
      setLoading(false)
    }
  }

  const addItem = async (product, quantity = 1) => {
    const token = localStorage.getItem('token')
    
    if (token) {
      const response = await api.post('/cart/add', { productId: product._id, quantity })
      setItems(response.data.data.items || [])
    } else {
      const existing = items.find(item => item.product?._id === product._id || item.productId === product._id)
      
      if (existing) {
        const updated = items.map(item =>
          (item.product?._id === product._id || item.productId === product._id)
            ? { ...item, quantity: item.quantity + quantity }
            : item
        )
        setItems(updated)
        localStorage.setItem('cart', JSON.stringify(updated))
      } else {
        const newItem = { product, productId: product._id, quantity, price: product.price?.current || product.price }
        const updated = [...items, newItem]
        setItems(updated)
        localStorage.setItem('cart', JSON.stringify(updated))
      }
    }
  }

  const updateQuantity = async (itemId, quantity) => {
    const token = localStorage.getItem('token')
    
    if (quantity <= 0) {
      return removeItem(itemId)
    }

    if (token) {
      const response = await api.put(`/cart/update/${itemId}`, { quantity })
      setItems(response.data.data.items || [])
    } else {
      const updated = items.map(item =>
        (item.product?._id === itemId || item.productId === itemId)
          ? { ...item, quantity }
          : item
      )
      setItems(updated)
      localStorage.setItem('cart', JSON.stringify(updated))
    }
  }

  const removeItem = async (itemId) => {
    const token = localStorage.getItem('token')
    
    if (token) {
      const response = await api.delete(`/cart/remove/${itemId}`)
      setItems(response.data.data.items || [])
    } else {
      const updated = items.filter(item => item.product?._id !== itemId && item.productId !== itemId)
      setItems(updated)
      localStorage.setItem('cart', JSON.stringify(updated))
    }
  }

  const clearCart = async () => {
    const token = localStorage.getItem('token')
    
    if (token) {
      await api.delete('/cart/clear')
    }
    
    setItems([])
    localStorage.removeItem('cart')
  }

  const itemCount = items.reduce((sum, item) => sum + (item.quantity || 0), 0)
  
  const total = items.reduce((sum, item) => {
    const price = item.price || item.product?.price?.current || item.product?.price || 0
    return sum + (price * item.quantity)
  }, 0)

  return (
    <CartContext.Provider value={{ items, addItem, updateQuantity, removeItem, clearCart, itemCount, total, loading }}>
      {children}
    </CartContext.Provider>
  )
}

export const useCart = () => useContext(CartContext)
