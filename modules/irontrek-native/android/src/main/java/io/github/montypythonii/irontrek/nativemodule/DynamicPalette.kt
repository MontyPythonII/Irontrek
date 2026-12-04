package io.github.montypythonii.irontrek.nativemodule

import android.content.Context
import android.os.Build
import androidx.annotation.RequiresApi

/*
 * DynamicPalette
 * Reads the wallpaper-derived Material You tonal palettes (Android 12+) so the JavaScript theme can build the same dynamic colour scheme Compose would. Colours are returned as #RRGGBB strings keyed by palette and shade.
 */
object DynamicPalette
{
    private val shades = intArrayOf(0, 10, 50, 100, 200, 300, 400, 500, 600, 700, 800, 900, 1000)

    fun read(context : Context) : Map<String, Map<String, String>>?
    {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) return null
        return mapOf(
            "accent1" to palette(context, "accent1"),
            "accent2" to palette(context, "accent2"),
            "accent3" to palette(context, "accent3"),
            "neutral1" to palette(context, "neutral1"),
            "neutral2" to palette(context, "neutral2")
        )
    }

    @RequiresApi(Build.VERSION_CODES.S)
    private fun palette(context : Context, name : String) : Map<String, String>
    {
        val result = LinkedHashMap<String, String>()
        for (shade in shades)
        {
            val id = context.resources.getIdentifier("system_${name}_$shade", "color", "android")
            if (id != 0)
            {
                val color = context.getColor(id)
                result[shade.toString()] = String.format("#%06X", color and 0xFFFFFF)
            }
        }
        return result
    }
}
