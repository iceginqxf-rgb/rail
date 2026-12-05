export const MESSAGES = {
  // Common
  'common.cancel': { zh: '取消', en: 'Cancel' },
  'common.save': { zh: '保存', en: 'Save' },
  'common.create': { zh: '创建', en: 'Create' },
  'common.creating': { zh: '创建中...', en: 'Creating...' },
  'common.edit': { zh: '编辑', en: 'Edit' },
  'common.close': { zh: '关闭', en: 'Close' },
  'common.clear': { zh: '清除', en: 'Clear' },
  'common.today': { zh: '今天', en: 'Today' },
  'common.sync': { zh: '同步', en: 'Sync' },
  'common.syncing': { zh: '同步中', en: 'Syncing' },
  'common.pendingSync': { zh: '待同步', en: 'Pending sync' },
  'common.noPriority': { zh: '无优先级', en: 'No priority' },
  'common.unassigned': { zh: '未分配', en: 'Unassigned' },
  'common.noLabel': { zh: '无标签', en: 'No label' },
  'common.openInGithub': { zh: '在 GitHub 中打开', en: 'Open in GitHub' },

  // App shell
  'app.toggleSidebarTooltip': { zh: '收起/展开侧边栏 (⌘\\)', en: 'Toggle sidebar (⌘\\)' },
  'app.syncTooltip': { zh: '立即同步 GitHub (⌘R)', en: 'Sync with GitHub now (⌘R)' },
  'app.loadingProjects': { zh: '正在加载 GitHub Projects...', en: 'Loading GitHub Projects...' },
  'app.emptyProjectsHint': {
    zh: '你可以在左侧选择已有项目，或点击「新建」反向创建 GitHub Project',
    en: 'Select an existing project on the left, or click "New" to create a GitHub Project'
  },

  // Time formatting
  'time.justNow': { zh: '刚刚', en: 'just now' },
  'time.minutesAgo': { zh: '{n} 分钟前', en: '{n}m ago' },
  'time.hoursAgo': { zh: '{n} 小时前', en: '{n}h ago' },
  'time.daysAgo': { zh: '{n} 天前', en: '{n}d ago' },
  'time.lt1m': { zh: '<1分钟', en: '<1m' },

  // Sidebar
  'sidebar.allActive': { zh: '所有活跃任务', en: 'All active' },
  'sidebar.inProgressReview': { zh: '进行中 / 待验收', en: 'Active / Review' },
  'sidebar.favorites': { zh: '收藏', en: 'Favorites' },
  'sidebar.projects': { zh: 'Projects', en: 'Projects' },
  'sidebar.newProject': { zh: '新建', en: 'New' },
  'sidebar.newProjectTooltip': {
    zh: '新建 Project 并反向同步到 GitHub',
    en: 'Create a Project and sync to GitHub'
  },
  'sidebar.noEnabledAccountHint': {
    zh: '未检测到启用账号，请在左下角设置中检查 gh 登录或添加 PAT。',
    en: 'No active account found. Check gh CLI login or add a PAT in Settings.'
  },
  'sidebar.noActiveProjects': { zh: '暂无活跃 Project', en: 'No active projects' },
  'sidebar.settings': { zh: '设置', en: 'Settings' },
  'sidebar.searchTooltip': { zh: '全局搜索与命令 (⌘K)', en: 'Search & commands (⌘K)' },
  'sidebar.newIssueTooltip': { zh: '新建 Issue (C)', en: 'New Issue (C)' },
  'sidebar.pendingSyncTooltip': { zh: '待推送到 GitHub', en: 'Pending push to GitHub' },
  'sidebar.pinOnTop': { zh: '置顶悬浮在宿主窗口旁', en: 'Pin window above others' },
  'sidebar.unpinOnTop': { zh: '取消置顶悬浮', en: 'Unpin window' },
  'sidebar.toggleCompact': {
    zh: '切换窄栏伴随宽度 (430px / 1240px)',
    en: 'Toggle companion strip width (430px / 1240px)'
  },

  // Project Header & Display
  'header.overview': { zh: 'Overview', en: 'Overview' },
  'header.activity': { zh: 'Activity', en: 'Activity' },
  'header.issues': { zh: 'Issues', en: 'Issues' },
  'header.openProjectInGithub': { zh: '在 GitHub 中打开 Project', en: 'Open Project in GitHub' },
  'header.favorite': { zh: '收藏到 Favorites', en: 'Add to Favorites' },
  'header.unfavorite': { zh: '取消收藏', en: 'Remove from Favorites' },
  'header.newIssueBtn': { zh: 'New issue', en: 'New issue' },
  'header.newIssueTooltip': { zh: '新建任务 (C)', en: 'New issue (C)' },
  'header.filterIssues': { zh: '过滤任务', en: 'Filter issues' },
  'header.filterPlaceholder': {
    zh: '过滤任务标题、#编号或仓库名...',
    en: 'Filter by title, #number, or repo...'
  },
  'header.display': { zh: 'Display', en: 'Display' },
  'header.displayTooltip': {
    zh: 'Display 设置 (V 切换 List / Board)',
    en: 'Display options (V toggles List / Board)'
  },
  'header.displayCompactTooltip': { zh: 'Display 视图与显示设置', en: 'Display & view options' },
  'header.list': { zh: 'List', en: 'List' },
  'header.board': { zh: 'Board', en: 'Board' },
  'header.grouping': { zh: '分组方式', en: 'Grouping' },
  'header.ordering': { zh: '排序方式', en: 'Ordering' },
  'header.groupStatus': { zh: '状态', en: 'Status' },
  'header.groupPriority': { zh: '优先级', en: 'Priority' },
  'header.groupAssignee': { zh: '负责人', en: 'Assignee' },
  'header.groupAgent': { zh: 'Agent', en: 'Agent' },
  'header.groupRepo': { zh: '仓库', en: 'Repository' },
  'header.groupNone': { zh: '不分组', en: 'No grouping' },
  'header.orderPriority': { zh: '优先级', en: 'Priority' },
  'header.orderUpdated': { zh: '最近更新', en: 'Updated' },
  'header.orderNumber': { zh: '编号', en: 'Number' },
  'header.orderCompletedByRecency': {
    zh: '已完成按最近更新排序',
    en: 'Order completed by recency'
  },
  'header.sortAsc': { zh: '升序（点击切换降序）', en: 'Ascending (click for descending)' },
  'header.sortDesc': { zh: '降序（点击切换升序）', en: 'Descending (click for ascending)' },
  'header.showSubIssues': { zh: '显示子任务', en: 'Show sub-issues' },
  'header.listOptions': { zh: '列表选项', en: 'List options' },
  'header.boardOptions': { zh: '看板选项', en: 'Board options' },
  'header.nestedSubIssues': { zh: '子任务层级模式', en: 'Nested sub-issues' },
  'header.nestedMatching': { zh: 'Show matching', en: 'Show matching' },
  'header.nestedAll': { zh: 'Show all', en: 'Show all' },
  'header.showEmptyGroups': { zh: '显示空状态分组', en: 'Show empty groups' },
  'header.showCompleted': { zh: '已完成任务', en: 'Completed issues' },
  'header.completedAll': { zh: '全部显示', en: 'All' },
  'header.completedDay': { zh: '最近 1 天', en: 'Past day' },
  'header.completedWeek': { zh: '最近 1 周', en: 'Past week' },
  'header.completedMonth': { zh: '最近 1 个月', en: 'Past month' },
  'header.completedHidden': { zh: '隐藏已完成', en: 'Hidden' },
  'header.displayProperties': { zh: '显示字段', en: 'Display properties' },
  'header.propId': { zh: 'ID', en: 'ID' },
  'header.propStatus': { zh: 'Status', en: 'Status' },
  'header.propAssignee': { zh: 'Assignee', en: 'Assignee' },
  'header.propPriority': { zh: 'Priority', en: 'Priority' },
  'header.propLabels': { zh: 'Labels', en: 'Labels' },
  'header.propTimeInStatus': { zh: 'Time in status', en: 'Time in status' },
  'header.propRepo': { zh: 'Repo', en: 'Repo' },
  'header.propComments': { zh: 'Comments', en: 'Comments' },
  'header.propUpdated': { zh: 'Updated', en: 'Updated' },
  'header.propAgent': { zh: 'Agent', en: 'Agent' },
  'filter.addFilter': { zh: '添加筛选条件...', en: 'Add Filter...' },
  'filter.fieldStatus': { zh: '状态', en: 'Status' },
  'filter.fieldPriority': { zh: '优先级', en: 'Priority' },
  'filter.fieldAssignee': { zh: '负责人', en: 'Assignee' },
  'filter.fieldAgent': { zh: 'Agent', en: 'Agent' },
  'filter.fieldAgentStatus': { zh: 'Agent 状态', en: 'Agent Session' },
  'filter.fieldLabel': { zh: '标签', en: 'Labels' },
  'filter.fieldIssueType': { zh: '任务层级', en: 'Issue type' },
  'filter.fieldRepo': { zh: '仓库', en: 'Repository' },
  'filter.fieldUpdated': { zh: '更新时间', en: 'Updated' },
  'filter.fieldContent': { zh: '关键词内容', en: 'Content' },
  'filter.typeParent': { zh: '父任务 (Top-level)', en: 'Parent issue' },
  'filter.typeSubIssue': { zh: '子任务 (Sub-issue)', en: 'Sub-issue' },
  'filter.typeHasSubs': { zh: '包含子任务', en: 'Has sub-issues' },
  'filter.updated24h': { zh: '最近 24 小时', en: 'Past 24 hours' },
  'filter.updated7d': { zh: '最近 1 周', en: 'Past week' },
  'filter.updated30d': { zh: '最近 1 个月', en: 'Past month' },
  'filter.agentAny': { zh: '任意 Agent', en: 'Any agent' },
  'filter.agentNone': { zh: '无 Agent', en: 'No agent' },
  'filter.contentContains': { zh: '内容包含 “{q}”', en: 'Content contains "{q}"' },
  'filter.contentPrompt': { zh: '输入关键词后回车筛选标题、#编号或正文', en: 'Type keyword and press Enter' },
  'filter.opIs': { zh: '是', en: 'is' },
  'filter.opIsNot': { zh: '不是', en: 'is not' },
  'filter.opContains': { zh: '包含', en: 'contains' },
  'filter.opNotContains': { zh: '不包含', en: 'excludes' },
  'filter.opToggleTooltip': { zh: '点击切换 包含 / 排除', en: 'Click to toggle is / is not' },
  'filter.addMoreTooltip': { zh: '继续添加筛选条件 (F)', en: 'Add another filter (F)' },
  'filter.noMatches': { zh: '没有匹配的筛选条件', en: 'No matching filters' },
  'filter.hiddenCount': {
    zh: '已通过筛选隐藏 {count} 条任务',
    en: '{count} issues hidden by filters'
  },
  'filter.clearFilters': { zh: '清除筛选', en: 'Clear Filters' },
  'header.themeLabel': { zh: '主题', en: 'Theme' },
  'header.themeAuto': { zh: '自动', en: 'Auto' },
  'header.themeLight': { zh: '浅色', en: 'Light' },
  'header.themeDark': { zh: '深色', en: 'Dark' },
  'header.fontLabel': { zh: '字号', en: 'Font' },
  'header.fontSm': { zh: '小', en: 'S' },
  'header.fontMd': { zh: '中', en: 'M' },
  'header.fontLg': { zh: '大', en: 'L' },
  'header.toggleRightPanel': { zh: '切换右侧 Properties 栏', en: 'Toggle right panel' },
  'header.allStatuses': { zh: '所有状态', en: 'All statuses' },
  'header.allPriorities': { zh: '所有优先级', en: 'All priorities' },

  // Right-hand Project Properties Panel
  'properties.title': { zh: 'Properties', en: 'Properties' },
  'properties.status': { zh: 'Status', en: 'Status' },
  'properties.completed': { zh: '已完成', en: 'Completed' },
  'properties.inProgress': { zh: 'In Progress', en: 'In Progress' },
  'properties.priority': { zh: 'Priority', en: 'Priority' },
  'properties.lead': { zh: 'Lead', en: 'Lead' },
  'properties.dates': { zh: 'Dates', en: 'Dates' },
  'properties.repo': { zh: 'Repo', en: 'Repo' },
  'properties.unboundRepo': { zh: '未绑定默认仓库', en: 'No default repo' },
  'properties.repoTooltip': { zh: '默认承载仓库', en: 'Default target repository' },
  'properties.github': { zh: 'GitHub', en: 'GitHub' },
  'properties.milestones': { zh: 'Milestones', en: 'Milestones' },
  'properties.newMilestoneTooltip': { zh: '新建父级 Milestone', en: 'New parent milestone' },
  'properties.milestonesEmpty': {
    zh: '将带有子任务的父级 Issue 作为 Milestone，在这里集中追踪阶段进度。',
    en: 'Add milestones to organize work within your project and track stage progress.'
  },
  'properties.progress': { zh: 'Progress', en: 'Progress' },
  'properties.scope': { zh: 'Scope', en: 'Scope' },
  'properties.started': { zh: 'Started', en: 'Started' },
  'properties.completedMetric': { zh: 'Completed', en: 'Completed' },
  'properties.target': { zh: 'Target', en: 'Target' },
  'properties.assignees': { zh: 'Assignees', en: 'Assignees' },
  'properties.labels': { zh: 'Labels', en: 'Labels' },
  'properties.pctOfTotal': { zh: '{pct}% · 共 {total}', en: '{pct}% of {total}' },
  'properties.activity': { zh: 'Activity', en: 'Activity' },
  'properties.seeAll': { zh: '全部', en: 'See all' },
  'properties.createdProject': {
    zh: '{login} 创建了项目 · {date}',
    en: '{login} created the project · {date}'
  },
  'properties.createdVerb': {
    zh: '创建了项目 · {date}',
    en: 'created the project · {date}'
  },

  // Project Overview
  'overview.updatedAt': { zh: '更新于 {date}', en: 'Updated {date}' },
  'overview.writeUpdate': { zh: '发布项目进展更新', en: 'Write project update' },
  'overview.description': { zh: '项目说明', en: 'Description' },
  'overview.descPlaceholder': {
    zh: '输入项目目标、对应本机目录或维护说明...',
    en: 'Add project goals, local workspace paths, or maintenance notes...'
  },
  'overview.saveDesc': { zh: '保存说明', en: 'Save' },
  'overview.descEmpty': {
    zh: '点击添加项目描述、上下文路径或验收说明...',
    en: 'Click to add project description, workspace context, or notes...'
  },
  'overview.milestonesEmpty': {
    zh: '暂无带子任务的父级 Milestone；在 Issues 中添加 sub-issues 后会自动汇总进度。',
    en: 'No parent milestones with sub-issues yet. Add sub-issues in Issues to track progress.'
  },

  // Project Activity
  'activity.update': { zh: 'Update', en: 'Update' },
  'activity.healthTooltip': { zh: '点击切换项目状态健康度', en: 'Click to cycle project health' },
  'activity.onTrack': { zh: '进展顺利', en: 'On track' },
  'activity.atRisk': { zh: '存在风险', en: 'At risk' },
  'activity.offTrack': { zh: '已偏离', en: 'Off track' },
  'activity.placeholder': { zh: '记录本次项目进展与风险同步...', en: 'Write a project update...' },
  'activity.scopeValue': {
    zh: '{scope} 个任务 · {started} 进行中',
    en: '{scope} issues · {started} started'
  },
  'activity.postUpdate': { zh: '发布更新', en: 'Post update' },
  'activity.recentIssues': { zh: '最近任务动态', en: 'Recent issue activity' },

  // Issue List View
  'list.emptyTitle': { zh: '当前视图下没有匹配的任务', en: 'No matching issues in this view' },
  'list.emptyHint': {
    zh: '可以在顶部 Display 中开启 Completed issues，或点击右上角 New issue 创建任务',
    en: 'Enable Completed issues in Display options, or click New issue to create one'
  },
  'list.priorityTooltip': {
    zh: '优先级：{label}（点击选择）',
    en: 'Priority: {label} (click to change)'
  },
  'list.assigneeTooltip': {
    zh: '负责人: {login}（点击切换 / A）',
    en: 'Assignee: {login} (click to change / A)'
  },
  'list.unassignedTooltip': { zh: '点击指派负责人 (A)', en: 'Assign owner (A)' },
  'list.newInGroupTooltip': { zh: '在 {group} 下新建任务', en: 'New issue in {group}' },
  'list.add': { zh: '添加', en: 'Add' },

  // Issue Board View
  'board.collapseTooltip': { zh: '折叠到隐藏列', en: 'Collapse column' },
  'board.newInColTooltip': { zh: '在 {col} 新建任务', en: 'New issue in {col}' },
  'board.assigneeTooltip': { zh: '负责人: {login}', en: 'Assignee: {login}' },
  'board.unassignedTooltip': { zh: '点击指派负责人', en: 'Assign owner' },
  'board.hiddenColumns': { zh: '已隐藏列', en: 'Hidden columns' },
  'board.expandColTooltip': {
    zh: '点击展开此列，或将卡片拖入此状态',
    en: 'Click to expand column, or drop a card here'
  },
  'board.noIssues': { zh: '暂无任务', en: 'No issues' },

  // Issue Detail Drawer
  'drawer.backToList': { zh: '返回列表 (Esc)', en: 'Back to list (Esc)' },
  'drawer.prevIssue': { zh: '上一条', en: 'Previous issue' },
  'drawer.nextIssue': { zh: '下一条', en: 'Next issue' },
  'drawer.editTitleTooltip': { zh: '点击编辑标题', en: 'Click to edit title' },
  'drawer.assignTooltip': { zh: '点击指派负责人 (A)', en: 'Click to assign (A)' },
  'drawer.assignLabel': { zh: '指派', en: 'Assign' },
  'drawer.subIssueOf': { zh: '属于子任务', en: 'Sub-issue of' },
  'drawer.addSubIssues': { zh: '添加子任务', en: 'Add sub-issues' },
  'drawer.mergeConflicts': { zh: '合并冲突', en: 'Merge conflicts' },
  'drawer.subIssues': { zh: '子任务', en: 'Sub-issues' },
  'drawer.showAllSubs': { zh: '显示全部子任务', en: 'Show all sub-issues' },
  'drawer.hideCompletedSubs': { zh: '隐藏已完成子任务', en: 'Hide completed sub-issues' },
  'drawer.addSubIssue': { zh: '新增子任务', en: 'Add sub-issue' },
  'drawer.allSubsDoneHint': {
    zh: '所有子任务已完成（点击右上角筛选图标可全部显示）',
    en: 'All sub-issues completed (toggle the filter icon to show all)'
  },
  'drawer.subIssuePlaceholder': {
    zh: '输入子任务标题，回车创建...',
    en: 'Sub-issue title, press Enter to create...'
  },
  'drawer.descPlaceholder': {
    zh: '支持 Markdown 与 GFM 复选框...',
    en: 'Supports Markdown and GFM checkboxes...'
  },
  'drawer.noDesc': { zh: '暂无详细描述，点击编辑补充...', en: 'No description yet. Click Edit to add...' },
  'drawer.description': { zh: '描述', en: 'Description' },
  'drawer.pullRequests': { zh: '关联 Pull Requests', en: 'Pull Requests' },
  'drawer.openPrTooltip': { zh: '在 GitHub 中打开 PR', en: 'Open PR in GitHub' },
  'drawer.checksPassed': { zh: 'Checks 通过', en: 'Checks passed' },
  'drawer.checksFailed': { zh: 'Checks 失败', en: 'Checks failed' },
  'drawer.checksPending': { zh: 'Checks 运行中', en: 'Checks pending' },
  'drawer.draft': { zh: '草稿', en: 'Draft' },
  'drawer.readyForReview': { zh: '标为 Ready for review', en: 'Ready for review' },
  'drawer.conflictDisabled': {
    zh: '存在合并冲突，请先在仓库中解决冲突',
    en: 'Merge conflicts detected; resolve conflicts in the repo first'
  },
  'drawer.mergeWithMethod': {
    zh: '使用 {method} 合并 PR #{number}',
    en: 'Merge PR #{number} using {method}'
  },
  'drawer.switchMergeMethod': { zh: '切换合并方式', en: 'Change merge method' },
  'drawer.mergeMethodMerge': { zh: 'Create a merge commit', en: 'Create a merge commit' },
  'drawer.mergeMethodMergeDesc': {
    zh: '保留分支完整提交历史（默认）',
    en: 'Keep full branch commit history (default)'
  },
  'drawer.mergeMethodSquash': { zh: 'Squash and merge', en: 'Squash and merge' },
  'drawer.mergeMethodSquashDesc': {
    zh: '压缩为 1 条干净提交记录',
    en: 'Combine commits into one clean commit'
  },
  'drawer.mergeMethodRebase': { zh: 'Rebase and merge', en: 'Rebase and merge' },
  'drawer.mergeMethodRebaseDesc': {
    zh: '线性重放各条提交，无 merge 节点',
    en: 'Replay commits linearly without a merge commit'
  },
  'drawer.merged': { zh: '已合并', en: 'Merged' },
  'drawer.closed': { zh: '已关闭', en: 'Closed' },
  'drawer.loadingActivity': { zh: '加载讨论中...', en: 'Loading discussion...' },
  'drawer.activitySection': { zh: '讨论与动态', en: 'Activity' },
  'drawer.viewCommentOnGithub': { zh: '在 GitHub 中查看评论', en: 'View comment on GitHub' },
  'drawer.commentPlaceholder': {
    zh: '发表评论、验收反馈或补充说明...',
    en: 'Leave a comment or review note...'
  },
  'drawer.sendHint': { zh: '⌘ Enter 发送', en: '⌘ Enter to send' },
  'drawer.sendComment': { zh: '发送评论', en: 'Send comment' },
  'drawer.backToProject': { zh: '返回项目', en: 'Back to project' },
  'drawer.openIssueInGithub': { zh: '在 GitHub 中打开 Issue', en: 'Open Issue in GitHub' },
  'drawer.propertiesTitle': { zh: '属性', en: 'Properties' },
  'drawer.parentIssue': { zh: '父任务', en: 'Parent issue' },
  'drawer.emptyLabels': { zh: '暂无标签', en: 'No labels' },

  // Create Issue Modal
  'createIssue.title': { zh: '新建 Issue', en: 'New Issue' },
  'createIssue.titlePlaceholder': { zh: '任务标题...', en: 'Issue title...' },
  'createIssue.bodyPlaceholder': {
    zh: '补充描述、验收条件或 Agent 会话链接（支持 Markdown）...',
    en: 'Add description, acceptance criteria, or agent session link (Markdown)...'
  },
  'createIssue.targetRepo': { zh: '目标仓库', en: 'Repository' },
  'createIssue.parentIssue': { zh: '父任务（可选）', en: 'Parent issue (optional)' },
  'createIssue.noParent': { zh: '无（顶级任务）', en: 'None (top-level)' },
  'createIssue.status': { zh: '状态', en: 'Status' },
  'createIssue.priority': { zh: '优先级', en: 'Priority' },
  'createIssue.noWritableRepo': {
    zh: '当前账号暂无可写入仓库，请先在 Settings 绑定或新建一个仓库。',
    en: 'No writable repo found for this account. Link or create one in Settings.'
  },
  'createIssue.submit': { zh: '创建 Issue', en: 'Create Issue' },

  // Create Project Modal
  'createProject.title': {
    zh: '新建 Project（反向同步到 GitHub）',
    en: 'New Project (Sync to GitHub)'
  },
  'createProject.account': { zh: '归属 GitHub 账号', en: 'GitHub account' },
  'createProject.name': { zh: 'Project 名称', en: 'Project name' },
  'createProject.namePlaceholder': {
    zh: '例如：Agent Flow 或 Core Roadmap',
    en: 'e.g., Agent Flow or Core Roadmap'
  },
  'createProject.shortDesc': { zh: '简短说明（可选）', en: 'Short description (optional)' },
  'createProject.shortDescPlaceholder': {
    zh: '一句话介绍项目目标...',
    en: 'One-line project goal...'
  },
  'createProject.cloneTemplate': {
    zh: '从 6 列模板克隆（copyProjectV2）',
    en: 'Clone 6-column template (copyProjectV2)'
  },
  'createProject.cloneTemplateYes': {
    zh: '将完整继承模板的 Backlog / Todo / In Progress / In Review / Done / Canceled 状态列与字段。',
    en: 'Inherits Backlog / Todo / In Progress / In Review / Done / Canceled columns and fields.'
  },
  'createProject.cloneTemplateNo': {
    zh: '当前账号尚未在 Settings 中指定模板 Project，将先用标准 createProjectV2 创建。',
    en: 'No template project configured for this account yet; creates via standard createProjectV2.'
  },
  'createProject.defaultRepo': {
    zh: '默认承载 Issues 的仓库（GitHub Issue 必须挂在仓库下）',
    en: 'Default repository for issues (GitHub issues belong to a repo)'
  },
  'createProject.repoExisting': { zh: '绑定已有仓库', en: 'Existing repo' },
  'createProject.repoCreatePrivate': { zh: '自动建私有库', en: 'Create private repo' },
  'createProject.repoNone': { zh: '暂不绑定', en: 'None for now' },
  'createProject.privateRepoPlaceholder': {
    zh: '私有仓库名（留空则按 Project 名自动生成）',
    en: 'Private repo name (leave blank to auto-generate)'
  },
  'createProject.submitting': { zh: '正在创建并同步...', en: 'Creating & syncing...' },
  'createProject.submit': { zh: '创建 Project', en: 'Create Project' },

  // Settings Modal
  'settings.title': { zh: '偏好设置', en: 'Settings' },
  'settings.closeTitle': { zh: '关闭设置', en: 'Close settings' },
  'settings.tabAppearance': { zh: '外观与同步', en: 'Appearance & Sync' },
  'settings.tabAccounts': { zh: 'GitHub 账号', en: 'GitHub Accounts' },
  'settings.tabRepos': { zh: '默认仓库', en: 'Default Repos' },
  'settings.appearanceTitle': { zh: '外观与同步', en: 'Appearance & Sync' },
  'settings.appearanceDesc': {
    zh: '调整界面主题、语言、文字行距与后台同步频率。',
    en: 'Configure theme, language, density, and background sync interval.'
  },
  'settings.themeTitle': { zh: '主题模式', en: 'Theme' },
  'settings.themeDesc': {
    zh: '默认跟随 macOS 系统深浅外观',
    en: 'Follows macOS appearance by default'
  },
  'settings.themeSystem': { zh: '跟随系统', en: 'System' },
  'settings.themeLight': { zh: '浅色', en: 'Light' },
  'settings.themeDark': { zh: '深色', en: 'Dark' },
  'settings.langTitle': { zh: '界面语言', en: 'Language' },
  'settings.langDesc': {
    zh: '支持跟随系统或手动切换中文 / English',
    en: 'Follow system locale or switch between 中文 / English'
  },
  'settings.langSystem': { zh: '跟随系统', en: 'System' },
  'settings.densityTitle': { zh: '字体与行密度', en: 'Font & Density' },
  'settings.densityDesc': {
    zh: '支持随时使用 ⌘- / ⌘+ 快速调整',
    en: 'Also adjustable anytime with ⌘- / ⌘+'
  },
  'settings.densitySm': { zh: '紧凑 小', en: 'Compact' },
  'settings.densityMd': { zh: '标准 中', en: 'Default' },
  'settings.densityLg': { zh: '舒适 大', en: 'Relaxed' },
  'settings.syncFreqTitle': { zh: '后台同步频率', en: 'Background sync' },
  'settings.syncFreqDesc': {
    zh: '所有操作即时更新界面，后台定时拉取远端变更',
    en: 'Optimistic local UI updates with periodic background pull'
  },
  'settings.sync15s': { zh: '每 15 秒', en: 'Every 15s' },
  'settings.sync25s': { zh: '每 25 秒', en: 'Every 25s' },
  'settings.sync45s': { zh: '每 45 秒', en: 'Every 45s' },
  'settings.sync60s': { zh: '每 60 秒', en: 'Every 60s' },
  'settings.accountsTitle': { zh: 'GitHub 账号与看板模板', en: 'GitHub Accounts & Templates' },
  'settings.accountsDesc': {
    zh: '管理已接入的 GitHub 账号，并指定新建项目时沿用的看板列模板。',
    en: 'Manage connected GitHub accounts and choose templates for new projects.'
  },
  'settings.removePatTooltip': { zh: '移除 PAT 账号', en: 'Remove PAT account' },
  'settings.syncErrorPrefix': { zh: '同步报错：{msg}', en: 'Sync error: {msg}' },
  'settings.templateLabel': { zh: '新建项目复用模板', en: 'Project template' },
  'settings.defaultColumns': {
    zh: '默认标准列（不复制模板）',
    en: 'Default columns (no template copy)'
  },
  'settings.patPlaceholder': {
    zh: '添加 GitHub PAT Token（需 repo + project 权限）...',
    en: 'Add GitHub PAT Token (requires repo + project scopes)...'
  },
  'settings.addPatBtn': { zh: '添加', en: 'Add' },
  'settings.reposTitle': { zh: '默认建 Issue 仓库', en: 'Default Issue Repositories' },
  'settings.reposDesc': {
    zh: '为每个 Project 指定新建任务时默认写入的 GitHub 仓库。',
    en: 'Choose the default GitHub repository when creating issues per project.'
  },
  'settings.unboundRepo': { zh: '未绑定默认仓库', en: 'No default repository' },

  // Command Palette
  'cmd.scopeAll': { zh: '全部', en: 'All' },
  'cmd.scopeAllPlaceholder': {
    zh: '搜索 Issue、Project 或快捷指令...',
    en: 'Search issues, projects, or commands...'
  },
  'cmd.scopeIssuesPlaceholder': {
    zh: '按标题、#编号或仓库搜索 Issue...',
    en: 'Search issues by title, #number, or repo...'
  },
  'cmd.scopeProjectsPlaceholder': { zh: '搜索 GitHub Project...', en: 'Search GitHub Projects...' },
  'cmd.scopeCommands': { zh: '指令', en: 'Commands' },
  'cmd.scopeCommandsPlaceholder': {
    zh: '搜索视图、主题、语言、字号或窗口控制...',
    en: 'Search views, themes, language, font size, or window actions...'
  },
  'cmd.scopeBtnTooltip': { zh: '切换搜索范围 (Tab)', en: 'Switch scope (Tab)' },
  'cmd.clearSearch': { zh: '清空搜索', en: 'Clear search' },
  'cmd.noResults': { zh: '未找到匹配结果', en: 'No matching results' },
  'cmd.quickActions': { zh: '快捷操作', en: 'Commands' },
  'cmd.recentUpdates': { zh: '最近更新', en: 'Recent issues' },
  'cmd.footerHint': { zh: 'Tab 切换范围 · ↵ 确认', en: 'Tab switch scope · ↵ confirm' },
  'cmd.newIssue': { zh: '新建 Issue', en: 'New Issue' },
  'cmd.newProject': {
    zh: '新建 Project（反向同步 GitHub）',
    en: 'New Project (Sync to GitHub)'
  },
  'cmd.switchToList': { zh: '切换到 List 列表视图', en: 'Switch to List view' },
  'cmd.switchToBoard': { zh: '切换到 Board 看板视图', en: 'Switch to Board view' },
  'cmd.syncAll': { zh: '立即与 GitHub 双向同步', en: 'Sync with GitHub now' },
  'cmd.themeSystem': { zh: '主题：跟随 macOS 系统', en: 'Theme: Follow macOS system' },
  'cmd.themeLight': { zh: '主题：浅色模式 (Light)', en: 'Theme: Light' },
  'cmd.themeDark': { zh: '主题：深色模式 (Dark)', en: 'Theme: Dark' },
  'cmd.langSystem': { zh: '语言：跟随系统 (System)', en: 'Language: Follow system' },
  'cmd.langZh': { zh: '语言：切换为简体中文', en: 'Language: Switch to Chinese (中文)' },
  'cmd.langEn': { zh: '语言：切换为 English', en: 'Language: Switch to English' },
  'cmd.cycleFont': {
    zh: '循环切换字体大小（当前：{size}）',
    en: 'Cycle font size (current: {size})'
  },
  'cmd.togglePin': { zh: '切换窗口置顶悬浮', en: 'Toggle always on top' },
  'cmd.detach': { zh: '取消贴附 ({app})', en: 'Detach from {app}' },
  'cmd.toggleCompact': {
    zh: '切换窄栏伴随模式 (430px / 1240px)',
    en: 'Toggle companion width (430px / 1240px)'
  },

  // Dock Popover
  'dock.attachedTo': { zh: '已贴附到 {app}', en: 'Attached to {app}' },
  'dock.attachTooltip': { zh: '贴附到指定 App 窗口侧边', en: 'Attach beside a target app window' },
  'dock.attachLabel': { zh: '贴附', en: 'Attach' },
  'dock.header': { zh: '贴附到指定 App', en: 'Attach to App' },
  'dock.detach': { zh: '取消贴附', en: 'Detach' },
  'dock.chooseWindow': { zh: '选择窗口', en: 'Choose window' },
  'dock.filterPlaceholder': { zh: '筛选运行中的应用...', en: 'Filter running apps...' },
  'dock.clearFilter': { zh: '清空筛选', en: 'Clear filter' },
  'dock.refreshTooltip': { zh: '刷新应用列表', en: 'Refresh running apps' },
  'dock.loadingApps': { zh: '正在读取运行中的应用...', en: 'Reading running apps...' },
  'dock.noMatchingApps': { zh: '未找到匹配应用', en: 'No matching apps' },
  'dock.visible': { zh: '可见', en: 'Visible' },
  'dock.side': { zh: '贴附方向', en: 'Dock side' },
  'dock.sideLeft': { zh: '左侧', en: 'Left' },
  'dock.sideRight': { zh: '右侧', en: 'Right' },
  'dock.autoFit': { zh: '自动腾出空间', en: 'Auto-fit target' },
  'dock.autoHide': { zh: '随目标 App 显隐', en: 'Auto-hide with target' },
  'dock.axTitle': { zh: '辅助功能权限', en: 'Accessibility' },
  'dock.axGranted': { zh: '已授权', en: 'Granted' },
  'dock.axHint': { zh: '授权辅助功能可实时跟随', en: 'Grant Accessibility to track smoothly' },
  'dock.axGrantBtn': { zh: '去授权', en: 'Grant' },

  // Pickers & Popovers
  'picker.statusPlaceholder': { zh: '更改状态...', en: 'Change status...' },
  'picker.noMatchingStatus': { zh: '未找到匹配状态', en: 'No matching status' },
  'picker.priorityPlaceholder': { zh: '更改优先级...', en: 'Change priority...' },
  'picker.noMatchingPriority': { zh: '未找到匹配优先级', en: 'No matching priority' },
  'picker.assigneePlaceholder': { zh: '搜索或指派负责人...', en: 'Assign to...' },
  'picker.noMatchingAssignee': { zh: '未找到匹配成员', en: 'No matching member' },
  'picker.subIssuePlaceholder': { zh: '搜索子任务...', en: 'Search sub-issues...' },
  'picker.noMatchingSubIssue': { zh: '未找到匹配子任务', en: 'No matching sub-issues' },
  'picker.collapseInlineSubs': { zh: '在列表中折叠子任务', en: 'Collapse sub-issues inline' },
  'picker.expandInlineSubs': { zh: '在列表中展开子任务', en: 'Expand sub-issues inline' },

  // StatusIcons & AgentBadge
  'icon.priority': { zh: '优先级: {label}', en: 'Priority: {label}' },
  'icon.setPriority': { zh: '设置优先级', en: 'Set priority' },
  'icon.subProgress': {
    zh: '子任务进度: {completed}/{total}（点击展开/收起）',
    en: 'Sub-issues: {completed}/{total} (click to toggle)'
  },
  'agent.running': { zh: '运行中', en: 'Running' },
  'agent.review': { zh: '待验收', en: 'In Review' },
  'agent.idle': { zh: '等待中', en: 'Idle' },
  'agent.done': { zh: '已完成', en: 'Done' },
  'agent.openSession': { zh: '打开 {label}{suffix}', en: 'Open {label}{suffix}' },
  'agent.statusSuffix': { zh: '（{status}）', en: ' ({status})' }
} as const

export type MessageKey = keyof typeof MESSAGES
