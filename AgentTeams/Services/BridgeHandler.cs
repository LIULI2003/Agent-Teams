using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text.Json;
using AgentTeams.ViewModels;

namespace AgentTeams.Services;

/// <summary>
/// v26.0：界面无关的**桥处理器** —— WebView2（WPF 宿主）与本地 HTTP（Electron/Tauri 壳）共用。
/// 输入：{ cmd, id, ...payload }；输出：data 对象（由调用方包成 {cmd,id,data}）。
/// </summary>
public static class BridgeHandler
{
    private static readonly ClawService clawService = new();

    /// <summary>取某个 AI 的有效头像（data URL / http URL；脏值返回空）。</summary>
    private static string AvatarOf(MainViewModel vm, string name)
    {
        var a = vm.Agents.FirstOrDefault(x => x.Name == name);
        var v = a?.Avatar ?? "";
        return v.StartsWith("data:image", StringComparison.OrdinalIgnoreCase)
            || v.StartsWith("http", StringComparison.OrdinalIgnoreCase) ? v : "";
    }

    /// <summary>复制一个 AI 配置，替换模型名（用于 embedding 模型与对话模型不同的情况）。</summary>
    private static Models.Agent CloneWithModel(Models.Agent src, string model) => new()
    {
        Id = src.Id,
        Name = src.Name,
        BaseUrl = src.BaseUrl,
        ApiKey = src.ApiKey,
        Model = model,
    };

    public static object? Evaluate(MainViewModel _vm, JsonElement root, string cmd)
    {
        object? data = null;
        switch (cmd)
        {
                    case "ping":
                        data = new { ok = true };
                        break;

                    // v36.0：零 WPF —— 进程没有窗口，窗口控制交给外部壳（Electron 的 −/□/× 与 preload）。
                    // 这几个命令保留是为了老前端不报错，统一回 headless 让壳自己处理。
                    case "win.min":
                    case "win.max":
                    case "win.state":
                    case "win.close":
                    case "win.drag":
                        data = new { ok = false, headless = true, max = false };
                        break;

                    case "groups":
                        data = new
                        {
                            current = _vm.SelectedGroup?.Id,
                            items = _vm.Groups.Select(g => new
                            {
                                id = g.Id,
                                name = g.Name,
                                kind = g.IsWork ? "work" : g.IsDirect ? "direct" : "group",
                                members = g.AgentIds?.Count ?? 0,
                                ws = g.WorkspacePath ?? "",
                                busy = false,
                            }).ToList(),
                        };
                        break;

                    case "select":
                        {
                            var gid = root.TryGetProperty("id2", out var g2) ? g2.GetString() : null;
                            if (string.IsNullOrEmpty(gid) && root.TryGetProperty("groupId", out var g3)) gid = g3.GetString();
                            var target = _vm.Groups.FirstOrDefault(g => g.Id == gid);
                            if (target is not null) _vm.SelectedGroup = target;
                            data = new { ok = target is not null };
                            break;
                        }

                    case "cards":
                        {
                            // v38.1：卡片补上「最近一条回复 / 消息数」，这样点开大卡片不是空的
                            var grp = _vm.SelectedGroup;
                            var byAgent = new Dictionary<string, (string Text, int Count)>(StringComparer.Ordinal);
                            if (grp is not null)
                            {
                                foreach (var m in _vm.Messages)
                                {
                                    var who = m.AgentName ?? "";
                                    if (who.Length == 0) continue;
                                    byAgent.TryGetValue(who, out var st);
                                    byAgent[who] = ((m.Content ?? "").Trim(), st.Count + 1);
                                }
                            }

                            data = _vm.AgentCards?.Select(card =>
                            {
                                byAgent.TryGetValue(card.Name, out var last);
                                return new
                                {
                                    id = card.Name,
                                    name = card.Name,
                                    role = card.Role,
                                    output = card.Output,
                                    status = card.Status,
                                    color = "#6E8BFF",
                                    avatar = AvatarOf(_vm, card.Name),
                                    lastText = last.Text ?? "",
                                    msgCount = last.Count,
                                };
                            }).ToList();
                            break;
                        }

                    case "settings":
                        data = new
                        {
                            theme = _vm.GetSetting("theme") ?? "light",
                            rag_enabled = _vm.RagEnabled,
                            rag_topk = _vm.RagTopK,
                            embedding_model = _vm.EmbeddingModel,
                            identity_cards = _vm.LoadIdentityCards().Select(x => new { id = x.Id, name = x.Name }).ToList(),
                        };
                        break;

                    case "save":
                        {
                            var key = root.TryGetProperty("key", out var k2) ? k2.GetString() ?? "" : "";
                            var val = root.TryGetProperty("value", out var v2) ? v2.GetString() ?? "" : "";
                            if (key.Length > 0)
                            {
                                // v25.2：主题只存进设置，由 React 的 data-theme 应用（WPF 主题服务已删除）
                                _vm.SaveSetting(key, val);
                            }
                            data = new { ok = true };
                        }
                        break;

                    case "team":
                        {
                            var g = _vm.SelectedGroup;
                            data = new
                            {
                                group = g?.Name ?? "",
                                mode = g?.Mode.ToString() ?? "Parallel",
                                host = g?.HostAgentId ?? "",
                                members = (g is null
                                        ? Enumerable.Empty<Models.Agent>()
                                        : _vm.Agents.Where(a => g.AgentIds.Contains(a.Id)))
                                    .Select(a => new
                                    {
                                        id = a.Id,
                                        name = a.Name,
                                        color = a.AvatarColor ?? "#6E8BFF",
                                        role = g is not null && g.Roles.TryGetValue(a.Id, out var r) ? r : "",
                                    }).ToList(),
                                cards = _vm.LoadIdentityCards().Select(x => new { id = x.Id, name = x.Name, prompt = x.Prompt }).ToList(),
                            };
                            break;
                        }

                    case "saveTeam":
                        {
                            var g = _vm.SelectedGroup;
                            if (g is not null)
                            {
                                g.Roles.Clear();
                                if (root.TryGetProperty("roles", out var rs) && rs.ValueKind == JsonValueKind.Object)
                                    foreach (var prop in rs.EnumerateObject())
                                        g.Roles[prop.Name] = prop.Value.GetString() ?? "";

                                var host = root.TryGetProperty("host", out var h2) ? h2.GetString() ?? "" : "";
                                if (host.Length > 0)
                                {
                                    g.HostAgentId = host;
                                    g.Mode = Models.GroupMode.Host;
                                }
                                else
                                {
                                    g.HostAgentId = null;
                                    if (g.Mode == Models.GroupMode.Host) g.Mode = Models.GroupMode.Parallel;
                                }
                                _vm.SaveGroup(g);
                            }
                            data = new { ok = true };
                            break;
                        }

                    case "saveCard":
                        {
                            var name = root.TryGetProperty("name", out var n2) ? n2.GetString() ?? "" : "";
                            var prompt = root.TryGetProperty("prompt", out var p2) ? p2.GetString() ?? "" : "";
                            if (name.Trim().Length > 0)
                            {
                                var cards = _vm.LoadIdentityCards();
                                var exist = cards.FirstOrDefault(x => x.Name == name.Trim());
                                if (exist is not null) exist.Prompt = prompt;
                                else cards.Add(new MainViewModel.IdentityCard
                                {
                                    Id = Guid.NewGuid().ToString("N"),
                                    Name = name.Trim(),
                                    Prompt = prompt,
                                });
                                _vm.SaveIdentityCards(cards);
                            }
                            data = new { ok = true };
                            break;
                        }

                    case "deleteCard":
                        {
                            var cid = root.TryGetProperty("cardId", out var c2) ? c2.GetString() ?? "" : "";
                            var cards = _vm.LoadIdentityCards();
                            cards.RemoveAll(x => x.Id == cid);
                            _vm.SaveIdentityCards(cards);
                            _vm.ClearKnowledge(cid);
                            data = new { ok = true };
                            break;
                        }

                    case "files":
                        {
                            var wsRoot = _vm.SelectedGroup?.WorkspacePath;
                            var path = root.TryGetProperty("path", out var pth) ? pth.GetString() : null;
                            if (string.IsNullOrWhiteSpace(path)) path = wsRoot;
                            var entries = new List<object>();
                            if (!string.IsNullOrWhiteSpace(path) && Directory.Exists(path))
                            {
                                var di = new DirectoryInfo(path);
                                foreach (var d in di.EnumerateDirectories().OrderBy(x => x.Name).Take(200))
                                    entries.Add(new { name = d.Name, path = d.FullName, dir = true, size = 0L });
                                foreach (var f in di.EnumerateFiles().OrderBy(x => x.Name).Take(400))
                                    entries.Add(new { name = f.Name, path = f.FullName, dir = false, size = f.Length });
                            }
                            data = new
                            {
                                root = wsRoot ?? "",
                                path = path ?? "",
                                exists = !string.IsNullOrWhiteSpace(path) && Directory.Exists(path),
                                entries,
                            };
                            break;
                        }

                    case "readFile":
                        {
                            var file = root.TryGetProperty("path", out var rp) ? rp.GetString() ?? "" : "";
                            var rootPath = _vm.SelectedGroup?.WorkspacePath ?? "";
                            string text = "";
                            var tooBig = false;
                            if (file.Length > 0 && File.Exists(file)
                                && (rootPath.Length == 0 || file.StartsWith(rootPath, StringComparison.OrdinalIgnoreCase)))
                            {
                                var fi = new FileInfo(file);
                                if (fi.Length > 512 * 1024) tooBig = true;
                                else text = File.ReadAllText(file);
                            }
                            data = new { path = file, text, tooBig };
                            break;
                        }

                    case "overview":
                        {
                            var chars = _vm.Messages.Sum(m => (m.Content ?? "").Length);
                            data = new
                            {
                                group = _vm.SelectedGroup?.Name ?? "",
                                kind = _vm.SelectedGroup?.IsWork == true ? "work"
                                     : _vm.SelectedGroup?.IsDirect == true ? "direct" : "group",
                                messages = _vm.Messages.Count,
                                agents = _vm.AgentCards?.Count ?? 0,
                                chars,
                                tokenTotal = _vm.TokenTotalText,
                                tokenSubtitle = _vm.TokenSubtitleText,
                                tokenHasData = _vm.TokenHasData,
                                bars = _vm.TokenBars.Select(b => new
                                {
                                    name = b.Name,
                                    total = b.TotalText,
                                    share = b.ShareText,
                                    width = b.BarWidth,
                                    color = b.BarColor,
                                }).ToList(),
                                busy = _vm.IsBusy,
                            };
                            break;
                        }

                    case "groupSettings":
                        {
                            var g = _vm.SelectedGroup;
                            data = new
                            {
                                id = g?.Id ?? "",
                                name = g?.Name ?? "",
                                description = g?.Description ?? "",
                                systemPrompt = g?.GroupSystemPrompt ?? "",
                                kind = g?.IsWork == true ? "work" : g?.IsDirect == true ? "direct" : "group",
                                members = (g is null
                                        ? Enumerable.Empty<Models.Agent>()
                                        : _vm.Agents.Where(a => g.AgentIds.Contains(a.Id)))
                                    .Select(a => new { id = a.Id, name = a.Name }).ToList(),
                                available = _vm.Agents.Select(a => new
                                {
                                    id = a.Id,
                                    name = a.Name,
                                    inGroup = g is not null && g.AgentIds.Contains(a.Id),
                                }).ToList(),
                            };
                            break;
                        }

                    case "saveGroup":
                        {
                            var g = _vm.SelectedGroup;
                            if (g is not null)
                            {
                                if (root.TryGetProperty("name", out var n3) && n3.GetString() is { Length: > 0 } nn) g.Name = nn;
                                if (root.TryGetProperty("description", out var d3)) g.Description = d3.GetString() ?? "";
                                if (root.TryGetProperty("systemPrompt", out var sp3)) g.GroupSystemPrompt = sp3.GetString() ?? "";

                                if (root.TryGetProperty("members", out var mem) && mem.ValueKind == JsonValueKind.Array)
                                {
                                    var ids = mem.EnumerateArray()
                                        .Select(x => x.GetString() ?? "")
                                        .Where(x => x.Length > 0)
                                        .ToList();
                                    g.AgentIds.Clear();
                                    foreach (var mid in ids) g.AgentIds.Add(mid);
                                }
                                _vm.SaveGroup(g);
                            }
                            data = new { ok = true };
                            break;
                        }

                    case "agents":
                        data = _vm.Agents.Select(a => new
                        {
                            id = a.Id,
                            name = a.Name,
                            provider = a.Provider,
                            baseUrl = a.BaseUrl,
                            model = a.Model,
                            hasKey = !string.IsNullOrWhiteSpace(a.ApiKey),
                            systemPrompt = a.SystemPrompt,
                            color = a.AvatarColor,
                            avatar = (a.Avatar ?? "").StartsWith("data:image", StringComparison.OrdinalIgnoreCase)
                                || (a.Avatar ?? "").StartsWith("http", StringComparison.OrdinalIgnoreCase)
                                ? a.Avatar! : "",
                        }).ToList();
                        break;

                    case "avatarResolve":
                    {
                        // v40.0：自动联网找头像 —— 按模型/服务商/BaseUrl 猜域名，抓 favicon，
                        // 返回 data URL 并存进 Agent.Avatar（重启后仍在）
                        var arid = root.TryGetProperty("agentId", out var ar1) ? ar1.GetString() ?? "" : "";
                        var ag = _vm.Agents.FirstOrDefault(x => x.Id == arid);
                        if (ag is null) { data = new { ok = false, error = "没有这个 AI" }; break; }

                        var domain = AvatarFetcher.GuessDomain(ag.Model, ag.Name, ag.BaseUrl);
                        if (domain is null) { data = new { ok = false, error = "认不出这个 AI 的域名" }; break; }

                        string? path = null;
                        try
                        {
                            path = AvatarFetcher.FetchAsync(domain, AvatarFetcher.CacheDir)
                                .GetAwaiter().GetResult();
                        }
                        catch (Exception ex) { AppLog.Error("[AVATAR] 抓取失败", ex); }

                        if (path is null || !File.Exists(path))
                        {
                            data = new { ok = false, domain, error = "没抓到图标" };
                            break;
                        }

                        var bytes = File.ReadAllBytes(path);
                        var ext = Path.GetExtension(path).ToLowerInvariant().TrimStart('.');
                        var mime = ext switch
                        {
                            "png" => "image/png",
                            "jpg" or "jpeg" => "image/jpeg",
                            "gif" => "image/gif",
                            "bmp" => "image/bmp",
                            "ico" => "image/x-icon",
                            _ => "image/png",
                        };
                        var dataUrl = $"data:{mime};base64,{Convert.ToBase64String(bytes)}";
                        ag.Avatar = dataUrl;
                        _vm.SaveAgent(ag);
                        data = new { ok = true, domain, bytes = bytes.Length, avatar = dataUrl };
                        break;
                    }

                case "agentTest":
                    {
                        var tid = root.TryGetProperty("agentId", out var ta) ? ta.GetString() ?? "" : "";
                        var tag = _vm.Agents.FirstOrDefault(x => x.Id == tid);
                        if (tag is null) { data = new { ok = false, error = "没有这个 AI" }; break; }
                        try
                        {
                            var url = (tag.BaseUrl ?? "").TrimEnd('/');
                            if (url.Length == 0) { data = new { ok = false, error = "BaseUrl 为空" }; break; }
                            if (!url.EndsWith("/chat/completions", StringComparison.OrdinalIgnoreCase))
                                url = url.EndsWith("/v1") || System.Text.RegularExpressions.Regex.IsMatch(url.Split('/').Last(), "^v\\d+$")
                                    ? url + "/chat/completions"
                                    : url + "/v1/chat/completions";

                            using var http = new System.Net.Http.HttpClient { Timeout = TimeSpan.FromSeconds(40) };
                            var body = JsonSerializer.Serialize(new
                            {
                                model = tag.Model,
                                messages = new[] { new { role = "user", content = "ping" } },
                                max_tokens = 8,
                            });
                            using var req = new System.Net.Http.HttpRequestMessage(System.Net.Http.HttpMethod.Post, url)
                            {
                                Content = new System.Net.Http.StringContent(body, System.Text.Encoding.UTF8, "application/json"),
                            };
                            req.Headers.TryAddWithoutValidation("Authorization", "Bearer " + (tag.ApiKey ?? ""));
                            using var resp = http.Send(req);
                            var txt = new System.IO.StreamReader(resp.Content.ReadAsStream()).ReadToEnd();
                            data = new
                            {
                                ok = resp.IsSuccessStatusCode,
                                status = (int)resp.StatusCode,
                                url,
                                body = txt.Length > 300 ? txt[..300] : txt,
                            };
                        }
                        catch (Exception ex) { data = new { ok = false, error = ex.Message }; }
                        break;
                    }

                case "groupPerm":
                    {
                        // 本群权限模式：read-only / workspace-write / danger-full-access
                        var g2 = _vm.SelectedGroup;
                        if (g2 is null) { data = new { mode = "workspace-write", ok = false }; break; }
                        var set = root.TryGetProperty("mode", out var mm) ? mm.GetString() ?? "" : "";
                        if (set is "read-only" or "workspace-write" or "danger-full-access")
                            _vm.SaveSetting("perm." + g2.Id, set);
                        var cur = _vm.GetSetting("perm." + g2.Id) ?? "workspace-write";
                        ClawLLMClient.PermissionMode = cur;
                        ClawLLMClient.AllowedTools = cur == "read-only"
                            ? new[] { "read_file", "glob_search", "grep_search", "todo_write" }
                            : null;
                        data = new { ok = true, mode = cur };
                        break;
                    }

                case "memories":
                    {
                        var q = root.TryGetProperty("query", out var mq) ? mq.GetString() ?? "" : "";
                        var list = _vm.RecallMemories(q, 50);
                        data = new { items = list };
                        break;
                    }

                case "memoryAdd":
                    {
                        var kind = root.TryGetProperty("kind", out var mk) ? mk.GetString() ?? "fact" : "fact";
                        var key = root.TryGetProperty("key", out var mkey) ? mkey.GetString() ?? "manual" : "manual";
                        var content = root.TryGetProperty("content", out var mc) ? mc.GetString() ?? "" : "";
                        if (content.Trim().Length == 0) { data = new { ok = false, error = "内容为空" }; break; }
                        _vm.StoreMemory(kind, key, content.Trim(), 0.9);
                        data = new { ok = true };
                        break;
                    }

                case "memoryClear":
                    {
                        _vm.ClearMemories();
                        data = new { ok = true };
                        break;
                    }

                case "kdocs":
                    {
                        // 某张身份卡的知识库文档
                        var cardId = root.TryGetProperty("cardId", out var kc) ? kc.GetString() ?? "" : "";
                        var docs = _vm.ListKnowledgeDocs(cardId)
                            .Select(d => new { id = d.Id, name = d.Name, chunks = d.ChunkCount, path = d.Path ?? "" })
                            .ToList();
                        data = new { items = docs };
                        break;
                    }

                case "kIngest":
                    {
                        // 把一段文本/文件入库（前端传 text + name；或 file 路径）
                        var cardId = root.TryGetProperty("cardId", out var kc2) ? kc2.GetString() ?? "" : "";
                        var name = root.TryGetProperty("name", out var kn) ? kn.GetString() ?? "未命名" : "未命名";
                        var text = root.TryGetProperty("text", out var kt) ? kt.GetString() ?? "" : "";
                        var file = root.TryGetProperty("file", out var kf) ? kf.GetString() ?? "" : "";
                        if (file.Length > 0 && File.Exists(file))
                        {
                            try { text = File.ReadAllText(file); if (name == "未命名") name = Path.GetFileName(file); }
                            catch (Exception ex) { data = new { ok = false, error = ex.Message }; break; }
                        }
                        if (text.Trim().Length == 0) { data = new { ok = false, error = "内容为空" }; break; }
                        var chunks = _vm.IngestKnowledgeTextAsync(cardId, name, text).GetAwaiter().GetResult();
                        data = new { ok = chunks > 0, chunks };
                        break;
                    }

                case "kDelete":
                    {
                        var docId = root.TryGetProperty("docId", out var kd) ? kd.GetString() ?? "" : "";
                        _vm.DeleteKnowledgeDoc(docId);
                        data = new { ok = true };
                        break;
                    }

                case "kClear":
                    {
                        var cardId = root.TryGetProperty("cardId", out var kc3) ? kc3.GetString() ?? "" : "";
                        _vm.ClearKnowledge(cardId);
                        data = new { ok = true };
                        break;
                    }

                case "doctor":
                    {
                        // 他的 claw doctor：auth / config / mcp / 沙箱 诊断
                        data = new { output = ClawService.Doctor() };
                        break;
                    }

                case "backupNow":
                    {
                        // Backup(label) 自己读数据目录；这里不传目录
                        var path = Services.BackupService.Backup("manual");
                        data = new { ok = path is not null, path = path ?? "" };
                        break;
                    }

                case "backupList":
                    {
                        data = new
                        {
                            items = Services.BackupService.List().Select(x => new
                            {
                                name = System.IO.Path.GetFileName(x.Path),
                                path = x.Path,
                                time = x.Time.ToString("yyyy-MM-dd HH:mm"),
                                size = x.Size,
                            }).ToList(),
                        };
                        break;
                    }

                case "models":
                    {
                        // v39.0：模型清单 = claw 自己的 aliases + 本应用已配置的 AI 模型
                        var aliases = new List<object>();
                        var clawJson = ClawService.ModelsJson();
                        if (!string.IsNullOrWhiteSpace(clawJson))
                        {
                            try
                            {
                                using var doc = JsonDocument.Parse(clawJson);
                                if (doc.RootElement.TryGetProperty("aliases", out var al) && al.ValueKind == JsonValueKind.Array)
                                {
                                    foreach (var a in al.EnumerateArray())
                                    {
                                        var nm = a.TryGetProperty("name", out var n4) ? n4.GetString() ?? "" : "";
                                        var md = a.TryGetProperty("model", out var m4) ? m4.GetString() ?? "" : "";
                                        if (nm.Length > 0) aliases.Add(new { name = nm, model = md, source = "claw" });
                                    }
                                }
                            }
                            catch { /* 解析失败就当没有 alias */ }
                        }

                        var agentModels = _vm.Agents.Select(a => new
                        {
                            name = a.Name,
                            model = a.Model ?? "",
                            source = "agent",
                        }).ToList();

                        data = new
                        {
                            current = ClawLLMClient.ModelOverride ?? "",
                            agents = agentModels,
                            aliases,
                        };
                        break;
                    }

                case "setModel":
                    {
                        var mv = root.TryGetProperty("model", out var m5) ? m5.GetString() ?? "" : "";
                        ClawLLMClient.ModelOverride = string.IsNullOrWhiteSpace(mv) ? null : mv;
                        data = new { ok = true, model = ClawLLMClient.ModelOverride ?? "" };
                        break;
                    }

                case "saveAgent":
                        {
                            var aid = root.TryGetProperty("agentId", out var a1) ? a1.GetString() ?? "" : "";
                            var agent = _vm.Agents.FirstOrDefault(x => x.Id == aid);
                            var isNew = agent is null;
                            if (agent is null)
                            {
                                agent = new Models.Agent();
                                _vm.Agents.Add(agent);
                            }
                            if (root.TryGetProperty("name", out var a2) && a2.GetString() is { Length: > 0 } an) agent.Name = an;
                            if (root.TryGetProperty("baseUrl", out var a3)) agent.BaseUrl = a3.GetString() ?? agent.BaseUrl;
                            if (root.TryGetProperty("model", out var a4)) agent.Model = a4.GetString() ?? "";
                            if (root.TryGetProperty("apiKey", out var a5) && a5.GetString() is { Length: > 0 } ak) agent.ApiKey = ak;
                            if (root.TryGetProperty("systemPrompt", out var a6)) agent.SystemPrompt = a6.GetString() ?? "";
                            if (root.TryGetProperty("color", out var a7) && a7.GetString() is { Length: > 0 } ac) agent.AvatarColor = ac;
                            if (isNew) agent.Name = string.IsNullOrWhiteSpace(agent.Name) ? "新 AI" : agent.Name;
                            _vm.SaveAgent(agent);
                            data = new { ok = true, id = agent.Id };
                            break;
                        }

                    case "deleteAgent":
                        {
                            var aid2 = root.TryGetProperty("agentId", out var d1) ? d1.GetString() ?? "" : "";
                            var del = _vm.Agents.FirstOrDefault(x => x.Id == aid2);
                            if (del is not null) _vm.DeleteAgent(del);
                            data = new { ok = del is not null };
                            break;
                        }

                    case "createGroup":
                        {
                            var name = root.TryGetProperty("name", out var g1) ? g1.GetString() ?? "" : "";
                            var members = root.TryGetProperty("members", out var gm) && gm.ValueKind == JsonValueKind.Array
                                ? gm.EnumerateArray().Select(x => x.GetString() ?? "").Where(x => x.Length > 0).ToList()
                                : new List<string>();
                            // 绑定工作区文件夹时创建的是 work 群组（AI 的产出会落盘到该文件夹）
                            var wsPath = root.TryGetProperty("workspacePath", out var wp) ? wp.GetString() ?? "" : "";

                            var kindIn = root.TryGetProperty("kind", out var kd) ? (kd.GetString() ?? "") : "";
                            var kind = kindIn is "work" or "direct" or "group"
                                ? kindIn
                                : !string.IsNullOrWhiteSpace(wsPath) ? "work"
                                  : members.Count == 1 ? "direct" : "group";

                            var g = new Models.Group
                            {
                                Name = string.IsNullOrWhiteSpace(name) ? "新群组" : name.Trim(),
                                Kind = kind,
                            };
                            if (!string.IsNullOrWhiteSpace(wsPath)) g.WorkspacePath = wsPath;
                            foreach (var mid in members) g.AgentIds.Add(mid);
                            _vm.SaveGroup(g);
                            _vm.SelectedGroup = g;
                            data = new { ok = true, id = g.Id };
                            break;
                        }

                    case "pickFolder":
                        {
                            // v36.0：零 WPF —— 进程没有窗口，不再弹原生文件夹对话框
                            // （原来的 Microsoft.Win32.OpenFolderDialog 属于 WPF）。
                            // React 侧拿到 ok=false 会自动退回浏览器的 showDirectoryPicker（Electron 可用）。
                            data = new { ok = false, headless = true, path = "", name = "" };
                            break;
                        }

                    case "deleteGroup":
                        {
                            var gid2 = root.TryGetProperty("groupId", out var dg) ? dg.GetString() ?? "" : "";
                            var dgrp = _vm.Groups.FirstOrDefault(x => x.Id == gid2);
                            if (dgrp is not null) _vm.DeleteGroup(dgrp);
                            data = new { ok = dgrp is not null };
                            break;
                        }

                    case "stop":
                        _vm.Cancel();
                        data = new { ok = true };
                        break;

                    case "license":
                        {
                            var s = Services.LicenseService.Current(
                                _vm.GetSetting("license_json"), _vm.GetSetting("first_run"));
                            data = new
                            {
                                valid = s.Valid,
                                isTrial = s.IsTrial,
                                trialDaysLeft = s.TrialDaysLeft,
                                trialTotal = Services.LicenseService.TotalTrialDays,
                                customer = s.License.Customer,
                                edition = s.License.Edition,
                                expires = s.License.Expires?.ToString("yyyy-MM-dd") ?? "",
                                error = s.License.Error ?? "",
                                machine = Services.LicenseService.MachineCode(),
                            };
                            break;
                        }

                    case "importLicense":
                        {
                            var json = root.TryGetProperty("json", out var lj) ? lj.GetString() ?? "" : "";
                            var info = Services.LicenseService.Verify(json);
                            if (info.Valid) _vm.SaveSetting("license_json", json);
                            data = new
                            {
                                ok = info.Valid,
                                error = info.Error ?? "",
                                customer = info.Customer,
                                edition = info.Edition,
                                expires = info.Expires?.ToString("yyyy-MM-dd") ?? "",
                            };
                            break;
                        }

                    case "fileSave":
                        {
                            var text = root.TryGetProperty("text", out var fs) ? fs.GetString() ?? "" : "";
                            var fb = _vm.FileBrowser;
                            var ok = false;
                            var err = "";
                            try
                            {
                                if (fb.SelectedPath is { Length: > 0 } sp)
                                {
                                    File.WriteAllText(sp, text);
                                    ok = true;
                                }
                            }
                            catch (Exception ex) { err = ex.Message; }
                            data = new { ok, error = err };
                            break;
                        }

                    case "fileOpen":
                        {
                            var path = root.TryGetProperty("path", out var fo) ? fo.GetString() ?? "" : "";
                            var fb = _vm.FileBrowser;
                            string text = "";
                            var ext = Path.GetExtension(path).ToLowerInvariant();
                            try { if (File.Exists(path)) text = File.ReadAllText(path); }
                            catch (Exception ex) { Services.AppLog.Error("读取文件失败", ex); }
                            // 让 FileBrowser 记住当前文件（保存/诊断要用）
                            try
                            {
                                if (fb.Nodes.Count == 0) fb.Load(_vm.SelectedGroup?.WorkspacePath);
                                var node = fb.Nodes.FirstOrDefault(n =>
                                    !n.IsFolder && string.Equals(n.Path, path, StringComparison.OrdinalIgnoreCase));
                                if (node is not null) fb.Select(node);
                            }
                            catch (Exception ex) { Services.AppLog.Error("FileBrowser 选中失败", ex); }
                            data = new { path, text, ext };
                            break;
                        }

                    case "fileBuild":
                        _vm.FileBrowser.Build();
                        data = new { ok = true };
                        break;

                    case "fileRun":
                        _vm.FileBrowser.Run();
                        data = new { ok = true };
                        break;

                    case "fileStop":
                        _vm.FileBrowser.StopRun();
                        data = new { ok = true };
                        break;

                    case "problems":
                        {
                            var fb = _vm.FileBrowser;
                            // Problem 只有 Level / Text；诊断项按同样字段兜底
                            data = new
                            {
                                problems = fb.Problems.Select(p => new
                                {
                                    level = p.Level,
                                    text = p.Text,
                                }).ToList(),
                                diagnostics = fb.Diagnostics.Select(d => new
                                {
                                    level = d.ToString(),
                                    text = d.ToString(),
                                }).ToList(),
                            };
                            break;
                        }

                    case "engine":
                    {
                        if (root.TryGetProperty("useLocal", out var ul))
                            _vm.SetEngine(ul.ValueKind == JsonValueKind.True || (ul.ValueKind == JsonValueKind.String && ul.GetString() == "local"));
                        data = new { engine = _vm.UseLocalEngine ? "local" : "claw" };
                        break;
                    }

                case "ragEmbedProbe":
                    {
                        // 用选定 AI 的 key 直接打 {base}/embeddings，返回原始状态+响应体（排障用）
                        var pid2 = root.TryGetProperty("agentId", out var pa) ? pa.GetString() ?? "" : "";
                        var pm = root.TryGetProperty("model", out var pmn) ? pmn.GetString() ?? "" : "";
                        var agx = string.IsNullOrWhiteSpace(pid2) ? _vm.Agents.FirstOrDefault()
                                                                  : _vm.Agents.FirstOrDefault(x => x.Id == pid2) ?? _vm.Agents.FirstOrDefault();
                        if (agx is null) { data = new { ok = false, error = "没有 AI 配置" }; break; }

                        var baseUrl = (agx.BaseUrl ?? "").TrimEnd('/');
                        var lastSeg = baseUrl.Split('/').LastOrDefault() ?? "";
                        var hasVer = System.Text.RegularExpressions.Regex.IsMatch(lastSeg, @"^v\d+$");
                        var url = hasVer ? baseUrl + "/embeddings" : baseUrl + "/v1/embeddings";
                        try
                        {
                            using var http = new System.Net.Http.HttpClient { Timeout = TimeSpan.FromSeconds(30) };
                            var payload = JsonSerializer.Serialize(new { model = pm, input = new[] { "测试" } });
                            using var req = new System.Net.Http.HttpRequestMessage(System.Net.Http.HttpMethod.Post, url)
                            {
                                Content = new System.Net.Http.StringContent(payload, System.Text.Encoding.UTF8, "application/json"),
                            };
                            req.Headers.TryAddWithoutValidation("Authorization", "Bearer " + agx.ApiKey);
                            using var resp = http.Send(req);
                            var body = new System.IO.StreamReader(resp.Content.ReadAsStream()).ReadToEnd();
                            data = new
                            {
                                ok = resp.IsSuccessStatusCode,
                                status = (int)resp.StatusCode,
                                url,
                                model = pm,
                                agent = agx.Name,
                                body = body.Length > 600 ? body[..600] : body,
                            };
                        }
                        catch (Exception ex) { data = new { ok = false, url, error = ex.Message }; }
                        break;
                    }

                case "ragIngest":
                    {
                        // 默认把他要索引的目录 = 当前会话工作区；也可传 dirs 数组
                        var dirs = new List<string>();
                        if (root.TryGetProperty("dirs", out var ds) && ds.ValueKind == JsonValueKind.Array)
                        {
                            foreach (var d in ds.EnumerateArray())
                                if (d.GetString() is { Length: > 0 } s && Directory.Exists(s)) dirs.Add(s);
                        }
                        else
                        {
                            var ws = _vm.SelectedGroup?.WorkspacePath;
                            if (!string.IsNullOrWhiteSpace(ws) && Directory.Exists(ws)) dirs.Add(ws!);
                        }
                        if (dirs.Count == 0) { data = new { ok = false, error = "没有可索引的目录" }; break; }

                        // 可指定用哪个 AI 做 embedding（DeepSeek 没有 /embeddings，需要 Qwen/OpenAI 这类）
                        var ragAgentId = root.TryGetProperty("agentId", out var raid) ? raid.GetString() ?? "" : "";
                        var embedModel = root.TryGetProperty("embeddingModel", out var em) ? em.GetString() ?? "" : "";
                        // embedding 供应商要和对话供应商分开：DeepSeek 没有 /embeddings（实测 404 空响应）
                        var agRag = !string.IsNullOrWhiteSpace(ragAgentId)
                            ? _vm.Agents.FirstOrDefault(x => x.Id == ragAgentId) ?? _vm.Agents.FirstOrDefault()
                            : _vm.Agents.FirstOrDefault(x =>
                                  (x.BaseUrl ?? "").Contains("qianwenaiapi", StringComparison.OrdinalIgnoreCase)
                                  || (x.BaseUrl ?? "").Contains("dashscope", StringComparison.OrdinalIgnoreCase)
                                  || (x.BaseUrl ?? "").Contains("openai", StringComparison.OrdinalIgnoreCase))
                              ?? _vm.Agents.FirstOrDefault();

                        // 默认 embedding 模型（Qwen 实测 text-embedding-v3 / v4 都可用）
                        if (string.IsNullOrWhiteSpace(embedModel) && agRag is not null
                            && (agRag.BaseUrl ?? "").Contains("qianwen", StringComparison.OrdinalIgnoreCase))
                            embedModel = "text-embedding-v3";
                        if (agRag is null) { data = new { ok = false, error = "还没有配置 AI" }; break; }
                        if (embedModel.Length > 0) agRag = CloneWithModel(agRag, embedModel);

                        var dbPath = System.IO.Path.Combine(
                            string.IsNullOrWhiteSpace(DatabaseService.ResolvedDataDirectory) ? AppContext.BaseDirectory : DatabaseService.ResolvedDataDirectory,
                            "claw-rag.db");
                        var svc = new ClawRagService(dbPath);
                        var output = svc.IngestDirsAsync(dirs, agRag).GetAwaiter().GetResult();
                        data = new { ok = true, dirs, output };
                        break;
                    }

                case "ragStats":
                    {
                        var dbPath2 = System.IO.Path.Combine(
                            string.IsNullOrWhiteSpace(DatabaseService.ResolvedDataDirectory) ? AppContext.BaseDirectory : DatabaseService.ResolvedDataDirectory,
                            "claw-rag.db");
                        var ag2 = _vm.Agents.FirstOrDefault();
                        var svc2 = new ClawRagService(dbPath2);
                        data = new { stats = svc2.StatsAsync(ag2?.BaseUrl, ag2?.ApiKey, ag2?.Model).GetAwaiter().GetResult() };
                        break;
                    }

                case "ragQuery":
                    {
                        var q = root.TryGetProperty("query", out var qq) ? qq.GetString() ?? "" : "";
                        var topK = root.TryGetProperty("topK", out var tk) && tk.TryGetInt32(out var tkv) ? tkv : 5;
                        var dbPath3 = System.IO.Path.Combine(
                            string.IsNullOrWhiteSpace(DatabaseService.ResolvedDataDirectory) ? AppContext.BaseDirectory : DatabaseService.ResolvedDataDirectory,
                            "claw-rag.db");
                        // 查询也要用"能做 embedding 的供应商"，否则 query 向量算不出来
                        var ragAgentId3 = root.TryGetProperty("agentId", out var ra3) ? ra3.GetString() ?? "" : "";
                        var embedModel3 = root.TryGetProperty("embeddingModel", out var em3) ? em3.GetString() ?? "" : "";
                        var ag3 = !string.IsNullOrWhiteSpace(ragAgentId3)
                            ? _vm.Agents.FirstOrDefault(x => x.Id == ragAgentId3) ?? _vm.Agents.FirstOrDefault()
                            : _vm.Agents.FirstOrDefault(x =>
                                  (x.BaseUrl ?? "").Contains("qianwenaiapi", StringComparison.OrdinalIgnoreCase)
                                  || (x.BaseUrl ?? "").Contains("dashscope", StringComparison.OrdinalIgnoreCase)
                                  || (x.BaseUrl ?? "").Contains("openai", StringComparison.OrdinalIgnoreCase))
                              ?? _vm.Agents.FirstOrDefault();
                        if (string.IsNullOrWhiteSpace(embedModel3)) embedModel3 = "text-embedding-v3";
                        if (ag3 is not null) ag3 = CloneWithModel(ag3, embedModel3);
                        var svc3 = new ClawRagService(dbPath3);
                        var hits = svc3.QueryAsync(q, topK, ag3?.BaseUrl, ag3?.ApiKey, ag3?.Model).GetAwaiter().GetResult();
                        data = new
                        {
                            ok = true,
                            hits = hits.Select(h => new { path = h.Path, snippet = h.Snippet, score = h.Score }).ToList(),
                        };
                        break;
                    }

                case "dialogs":
                    data = Views.GlassDialog.Drain()
                        .Select(d => new { title = d.Title, message = d.Message, kind = d.Kind }).ToList();
                    break;

                case "clawProbe":
                    {
                        var (ok, output) = ClawService.Probe();
                        data = new { ok, output, exe = ClawService.ExePath() ?? "" };
                        break;
                    }

                case "clawHistory":
                    data = new { count = ClawService.HistoryCount(_vm.SelectedGroup?.WorkspacePath) };
                    break;

                case "clawClearHistory":
                    ClawService.ClearHistory(_vm.SelectedGroup?.WorkspacePath);
                    data = new { ok = true };
                    break;

                case "clawRun":
                    {
                        var prompt = root.TryGetProperty("prompt", out var cp) ? cp.GetString() ?? "" : "";
                        if (prompt.Trim().Length == 0) { data = new { ok = false, error = "prompt 为空" }; break; }
                        // v29.0：把「选中 AI」的 BaseUrl / ApiKey / Model 直接喂给 claw，
                        // 让 claw 用它自己的 agent 循环 + 工具去跑（我们的后端不参与推理）。
                        var agentId2 = root.TryGetProperty("agentId", out var cai) ? cai.GetString() ?? "" : "";
                        var ag2 = string.IsNullOrWhiteSpace(agentId2)
                            ? _vm.Agents.FirstOrDefault()
                            : _vm.Agents.FirstOrDefault(x => x.Id == agentId2) ?? _vm.Agents.FirstOrDefault();

                        var env = new Dictionary<string, string>();
                        string? model2 = ag2?.Model;
                        if (ag2 is not null)
                        {
                            var baseUrl = ag2.BaseUrl ?? "";
                            // claw 的模型语法是 provider/model，provider 前缀决定了它走哪个客户端
                            var rawModel = (ag2.Model ?? "").Trim();
                            if (rawModel.Contains('/')) rawModel = rawModel[(rawModel.IndexOf('/') + 1)..];

                            if (baseUrl.Contains("anthropic", StringComparison.OrdinalIgnoreCase))
                            {
                                env["ANTHROPIC_BASE_URL"] = baseUrl;
                                env["ANTHROPIC_API_KEY"] = ag2.ApiKey ?? "";
                                model2 = "anthropic/" + rawModel;
                            }
                            else if (baseUrl.Contains("dashscope", StringComparison.OrdinalIgnoreCase))
                            {
                                env["DASHSCOPE_BASE_URL"] = baseUrl;
                                env["DASHSCOPE_API_KEY"] = ag2.ApiKey ?? "";
                                model2 = "dashscope/" + rawModel;
                            }
                            else
                            {
                                // 通用 OpenAI 兼容（DeepSeek / Kimi / GLM / 自建）
                                // 实测：openai/ 前缀不会被剥离（400），local/ 会被剥离并正确路由到
                                // OpenAI 兼容端点 —— 返回 "message":"OK" + usage，是真跑通了
                                env["OPENAI_API_KEY"] = ag2.ApiKey ?? "";
                                env["OPENAI_BASE_URL"] = baseUrl;
                                model2 = "local/" + rawModel;
                            }
                        }

                        ClawService.Reset();
                        // claw 自己的三种模式；UI 传 full 映射到 danger-full-access
                        var permIn = root.TryGetProperty("permission", out var cpm) ? cpm.GetString() ?? "" : "";
                        var permMode = permIn.Trim().ToLowerInvariant() switch
                        {
                            "read-only" or "readonly" => "read-only",
                            "full" or "danger" or "danger-full-access" => "danger-full-access",
                            _ => "workspace-write",
                        };

                        // 允许前端直接指定模型串（用于排障/高级用法）
                        if (root.TryGetProperty("modelOverride", out var mo) && mo.GetString() is { Length: > 0 } moText)
                            model2 = moText;

                        // workspace-write 下 bash 需要人工提权（会卡住非交互模式），
                        // 因此只放开文件类工具；要跑命令请在界面上选「完全权限」
                        // 用 claw 的规范工具名（read/write/edit 是别名，但 todo/task 不存在）
                        IReadOnlyList<string>? allowTools = permMode == "workspace-write"
                            ? new[] { "read_file", "write_file", "edit_file", "glob_search", "grep_search", "todo_write" }
                            : null;

                        _ = clawService.RunAsync(prompt, _vm.SelectedGroup?.WorkspacePath,
                            _ => { }, _ => { }, CancellationToken.None, model2, env, permMode, allowTools);
                        data = new { ok = true, agent = ag2?.Name, model = model2, provider = ag2?.BaseUrl };
                        break;
                    }

                case "clawOutput":
                    {
                        var (lines, running, exit) = ClawService.Snapshot();
                        data = new { lines, running, exit };
                        break;
                    }

                case "clawStop":
                    clawService.Stop();
                    data = new { ok = true };
                    break;

                case "clawStatus":
                    {
                        var (ok, output) = ClawService.Status(_vm.SelectedGroup?.WorkspacePath);
                        data = new { ok, output };
                        break;
                    }

                case "thread":
                        data = Thread(_vm);
                        break;

                    case "send":
                    {
                        if (root.TryGetProperty("model", out var sm))
                        {
                            var smv = sm.GetString() ?? "";
                            ClawLLMClient.ModelOverride = string.IsNullOrWhiteSpace(smv) ? null : smv;
                        }
                    }
                    goto case "send_impl";

                case "send_impl":
                        {
                            var text = root.TryGetProperty("text", out var tx) ? tx.GetString() ?? "" : "";
                            if (!string.IsNullOrWhiteSpace(text) && !_vm.IsBusy)
                            {
                                _vm.DraftText = text;
                                _ = _vm.SendAsync();
                            }
                            data = new { ok = true };
                            break;
                        }
                }

        return data;
    }

    /// <summary>会话流数据（cmd=thread 与推送共用）。</summary>
    public static object Thread(MainViewModel vm) => new
    {
        group = vm.SelectedGroup?.Name ?? "",
        busy = vm.IsBusy,
        messages = vm.Messages.Select(m => new
        {
            id = m.Id,
            role = m.Role == Models.MessageRole.User ? "user" : "ai",
            author = m.Role == Models.MessageRole.User ? "你" : (m.AgentName ?? "AI"),
            initial = (m.Role == Models.MessageRole.User ? "你" : (m.AgentName ?? "A"))
                .Substring(0, 1).ToUpperInvariant(),
            color = m.Agent?.AvatarColor ?? "#6E8BFF",
            text = m.Content,
            time = m.CreatedAt.ToLocalTime().ToString("HH:mm"),
        }).ToList(),
    };
}
