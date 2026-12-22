import { Worker } from "@notionhq/workers"

const worker = new Worker()
export default worker

worker.customBlock("recipeBook", {
  path: "./blocks/recipe-book",
  command: "npx vite build",
  output: "dist",
  name: "keb’s cookbook",
  description: "Browse recipes, edit ingredients and steps, log each cook with notes and adjustments, track how often you cook them, and rate them.",
  icon: { type: "emoji", emoji: "🍳" },
  slashCommand: "kebs-cookbook",
  version: 1,
  dataSources: {
    recipes: {
      name: "Recipes",
      description: "Recipes shown in the recipe book",
      icon: { type: "emoji", emoji: "🍳" },
      properties: {
        name: { name: "Name", type: "title" },
        ingredients: { name: "Ingredients", type: "rich_text" },
        checklist: { name: "Checklist state", type: "rich_text" },
        favorite: { name: "Favorite", type: "checkbox" },
        steps: { name: "Steps", type: "rich_text" },
        timesCooked: { name: "Times Cooked", type: "number" },
        rating: { name: "Rating", type: "number" },
        notes: { name: "Notes", type: "rich_text" },
        category: { name: "Category", type: "rich_text" },
        timeMinutes: { name: "Time (min)", type: "number" },
        servings: { name: "Servings", type: "number" },
      },
    },
    cookLog: {
      name: "Cook Log",
      description: "One entry per time a recipe was cooked, with notes and adjustments",
      icon: { type: "emoji", emoji: "📝" },
      properties: {
        name: { name: "Name", type: "title" },
        date: { name: "Date", type: "date" },
        recipe: { name: "Recipe", type: "relation" },
        notes: { name: "Notes", type: "rich_text" },
        adjustments: { name: "Adjustments", type: "rich_text" },
      },
    },
  },
  pages: {},
  grants: [
    { action: "page.read", resource: "data_source:recipes" },
    { action: "page.insert", resource: "data_source:recipes" },
    { action: "page.update", resource: "data_source:recipes" },
    { action: "page.archive", resource: "data_source:recipes" },
    { action: "page.read", resource: "data_source:cookLog" },
    { action: "page.insert", resource: "data_source:cookLog" },
    { action: "page.update", resource: "data_source:cookLog" },
  ],
})
